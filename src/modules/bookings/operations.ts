import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import type { booking } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import * as billingRepo from "@/modules/billing/repo";
import { toSummary } from "@/modules/billing/pure";
import type { StaffContext } from "@/modules/identity/access";
import { accraToday, lastDayToExclusive } from "@/modules/inventory/dates";
import { lockPlacementIncidentsShared, openIncidentCount } from "@/modules/inventory/incident-guard";
import { isPlacementEligibleForCommitments } from "@/modules/inventory/service";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import { payloadHash } from "@/modules/reservations/pure";
import { releaseFutureCommitments } from "@/modules/reservations/repo";
import { parseKey, transact, type RequestOptions, type ReservationDeps } from "@/modules/reservations/service";
import type { Replayable } from "@/modules/reservations/types";
import { creativeApprovedForBooking, manualCreativeRecordAllowed, reportEvidenceForBooking, reportExceptionAllowed } from "./ports";
import { canTransition, computeBlockers, isBlocked, TRANSITIONS, type BlockerInput, type BookingStatus, withinContract } from "./pure";
import * as repo from "./repo";
import { cancelSchema, gateRecordSchema, recordScheduleSchema, transitionSchema, type TransitionInput } from "./schema";
import type { BookingOperations, IncidentDto, RefundTrackingDto } from "./types";
import { toIncidentDto } from "./incidents";

/**
 * Booking lifecycle commands (Release B5): schedule readiness, the audited manual gate records, and the transitions
 * CONFIRMED to SCHEDULED to LIVE to COMPLETED plus CANCELLED. Every command re-authorizes in its own transaction, takes the booking row lock,
 * checks expectedVersion (409 when stale), and writes its audit row in the same transaction. A rejected command writes nothing.
 * Lock order: booking row, then (invoice row), then units (cancellation only). Blockers are computed from current data inside the lock.
 */

type Ctx = Pick<StaffContext, "userId">;
const STALE = "This booking changed since you loaded it. Reload and try again.";
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = () => new AdminError("NOT_FOUND", "Booking not found.");

async function lockedBooking(tx: DbExecutor, id: string, expectedVersion: number) {
  const b = await repo.lockBookingRow(tx, id);
  if (!b) throw notFound();
  if (b.version !== expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
  return b;
}

async function bumpVersion(tx: DbExecutor, b: repo.BookingRow, patch: Partial<typeof booking.$inferInsert> = {}) {
  const row = await repo.updateBookingRow(tx, b.id, b.version, patch);
  if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
  return row;
}

// ---------------------------------------------------------------- blockers and the operations view

async function paymentFacts(executor: DbExecutor, bookingId: string): Promise<{ invoice: "ISSUED" | "VOID" | null; paymentStatus: BlockerInput["paymentStatus"]; netPesewas: bigint }> {
  const invoices = await billingRepo.invoicesOfBooking(executor, bookingId);
  const issued = invoices.find((i) => i.state === "ISSUED");
  if (!issued) return { invoice: invoices.length ? "VOID" : null, paymentStatus: null, netPesewas: 0n };
  const s = (await billingRepo.sumsOf(executor, [issued.id])).get(issued.id)!;
  const summary = toSummary({ totalPesewas: BigInt(issued.totalPesewas), verifiedPesewas: s.verified, adjustedPesewas: s.adjusted, awaitingVerification: s.awaiting });
  return { invoice: "ISSUED", paymentStatus: summary.status, netPesewas: s.verified - s.adjusted };
}

async function blockerInput(executor: DbExecutor, b: repo.BookingRow, target: BlockerInput["target"], now: Date): Promise<BlockerInput> {
  const [facts, creative, report, placementIds, schedule] = await Promise.all([
    paymentFacts(executor, b.id),
    creativeApprovedForBooking(executor, b.id),
    reportEvidenceForBooking(executor, b.id),
    repo.placementIdsOf(executor, b.id),
    repo.findSchedule(executor, b.id),
  ]);
  let ineligible = 0;
  for (const pid of placementIds) if (!(await isPlacementEligibleForCommitments(executor, pid, now))) ineligible++;
  return {
    target,
    today: accraToday(now),
    startDate: b.startDate,
    endDate: b.endDate,
    invoice: facts.invoice,
    paymentStatus: facts.paymentStatus,
    creativeApproved: creative.approved,
    reportEvidenceApproved: report.approved,
    ineligiblePlacements: ineligible,
    openIncidents: await openIncidentCount(executor, placementIds),
    scheduleRecorded: schedule !== null,
  };
}

/** The blockers for one forward target, from current data. */
export async function blockersFor(executor: DbExecutor, b: repo.BookingRow, target: BlockerInput["target"], now: Date) {
  return computeBlockers(await blockerInput(executor, b, target, now));
}

function blockedError(blockers: Array<{ code: string; message: string }>): AdminError {
  return new AdminError("TRANSITION_BLOCKED", "The booking cannot make this move yet. Nothing was changed.", Object.fromEntries(blockers.map((x) => [x.code, x.message])));
}

async function refundTrackingOf(executor: DbExecutor, bookingId: string, c: NonNullable<Awaited<ReturnType<typeof repo.findCancellation>>>): Promise<RefundTrackingDto | null> {
  if (c.financialHandling === "NO_REFUND_DUE" || c.amountPesewas === null) return null;
  const kind = c.financialHandling === "CREDIT" ? "CREDIT" : "REFUND";
  const declared = BigInt(c.amountPesewas);
  const recorded = await repo.adjustmentTotalForBooking(executor, bookingId, kind);
  const state = recorded === declared ? "SETTLED" : recorded > declared ? "EXCEEDS" : "OUTSTANDING";
  return { kind, declaredPesewas: declared.toString(), recordedPesewas: recorded.toString(), outstandingPesewas: (declared > recorded ? declared - recorded : 0n).toString(), state };
}

export async function buildOperations(executor: DbExecutor, b: repo.BookingRow, now: Date): Promise<BookingOperations> {
  const status = b.status as BookingStatus;
  const [schedule, creative, reportEvidence, activation, cancellation, placementIds] = await Promise.all([
    repo.findSchedule(executor, b.id),
    creativeApprovedForBooking(executor, b.id),
    reportEvidenceForBooking(executor, b.id),
    repo.findActivation(executor, b.id),
    repo.findCancellation(executor, b.id),
    repo.placementIdsOf(executor, b.id),
  ]);
  const transitions: BookingOperations["transitions"] = [];
  for (const target of TRANSITIONS[status]) {
    transitions.push({ target, blockers: target === "CANCELLED" ? [] : await blockersFor(executor, b, target, now) });
  }
  const refundTracking = cancellation ? await refundTrackingOf(executor, b.id, cancellation) : null;
  const incidents: IncidentDto[] = (await repo.incidentsOfPlacements(executor, placementIds)).map(toIncidentDto);
  const open = incidents.filter((i) => i.state === "OPEN").length;
  return {
    bookingId: b.id,
    status,
    version: b.version,
    startDate: b.startDate,
    endDate: b.endDate,
    blocked: isBlocked(status, open),
    openIncidents: open,
    schedule: schedule ? { operatingWindow: schedule.operatingWindow, loopDescription: schedule.loopDescription, deviceReference: schedule.deviceReference, recordedBy: schedule.recordedBy, updatedAt: schedule.updatedAt, version: schedule.version } : null,
    creative,
    reportEvidence,
    activation: activation ? { activatedAt: activation.activatedAt, confirmedBy: activation.confirmedBy, evidenceNote: activation.evidenceNote } : null,
    cancellation: cancellation
      ? {
          refundTracking,
          reason: cancellation.reason,
          financialHandling: cancellation.financialHandling,
          amountPesewas: cancellation.amountPesewas === null ? null : String(cancellation.amountPesewas),
          releaseFrom: cancellation.releaseFrom,
          releasedReservations: cancellation.releasedReservations,
          keptReservations: cancellation.keptReservations,
          cancelledBy: cancellation.cancelledBy,
          createdAt: cancellation.createdAt,
        }
      : null,
    transitions,
    incidents,
  };
}

/** Staff read: gates, records, blocker lists per next move, and the derived blocked flag. */
export async function getBookingOperations(db: Database, ctx: Ctx, id: string, deps: { now?: Date } = {}): Promise<BookingOperations> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  return db.transaction(async (tx) => {
    const b = await repo.findBookingRow(tx, id);
    if (!b) throw notFound();
    return buildOperations(tx, b, deps.now ?? new Date());
  });
}

// ---------------------------------------------------------------- schedule readiness

/** Records or updates the schedule readiness (free text; the CMS arrives in B8). Allowed while the booking is CONFIRMED or SCHEDULED. */
export async function recordSchedule(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<BookingOperations>> {
  const parsed = recordScheduleSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `booking.schedule:${id}`, key, digest: payloadHash("schedule", id, d) } : null;
  return transact(db, idem, now, deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const b = await lockedBooking(tx, id, d.expectedVersion);
    if (b.status !== "CONFIRMED" && b.status !== "SCHEDULED") throw new AdminError("INVALID_TRANSITION", `The schedule can only be recorded while the booking is confirmed or scheduled. This booking is ${b.status.toLowerCase()}.`);
    const row = await repo.upsertSchedule(tx, { bookingId: id, operatingWindow: d.operatingWindow, loopDescription: d.loopDescription?.trim() || null, deviceReference: d.deviceReference, recordedBy: ctx.userId });
    const updated = await bumpVersion(tx, b);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "booking", entityId: id, action: "BOOKING_SCHEDULE_RECORDED", metadata: { scheduleVersion: row.version, hasLoopDescription: row.loopDescription !== null, version: updated.version }, requestId: options.requestId });
    return buildOperations(tx, updated, now);
  });
}

// ---------------------------------------------------------------- manual gate records

/**
 * The audited manual stand-in for a gate whose module does not exist yet: "creative approved (manual record)" until B6, and a report or
 * evidence exception until B9. The reason is mandatory, the row is append-only, and the audit event says which gate and by whom (never the reason text).
 */
export async function recordGateRecord(db: Database, ctx: Ctx, id: string, gate: "CREATIVE_APPROVED" | "REPORT_EVIDENCE", input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<BookingOperations>> {
  const parsed = gateRecordSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `booking.gate:${gate}:${id}`, key, digest: payloadHash(`gate:${gate}`, id, d) } : null;
  return transact(db, idem, now, deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const b = await lockedBooking(tx, id, d.expectedVersion);
    if (gate === "CREATIVE_APPROVED" && !manualCreativeRecordAllowed()) throw new AdminError("INVALID_TRANSITION", "Manual creative records are deprecated and disabled while creative storage is enabled. Approve the creative in the creative review queue.");
    if (gate === "REPORT_EVIDENCE" && !reportExceptionAllowed()) throw new AdminError("INVALID_TRANSITION", "Report exceptions are not allowed.");
    if (b.status === "COMPLETED" || b.status === "CANCELLED") throw new AdminError("INVALID_TRANSITION", `This booking is ${b.status.toLowerCase()}. Nothing can be recorded.`);
    await repo.insertGateRecord(tx, { bookingId: id, gate, kind: gate === "CREATIVE_APPROVED" ? "MANUAL_RECORD" : "EXCEPTION", reason: d.reason, recordedBy: ctx.userId });
    const updated = await bumpVersion(tx, b);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "booking",
      entityId: id,
      action: gate === "CREATIVE_APPROVED" ? "BOOKING_CREATIVE_MANUAL_RECORDED" : "BOOKING_REPORT_EXCEPTION_RECORDED",
      metadata: { gate, reasonGiven: true, version: updated.version },
      requestId: options.requestId,
    });
    return buildOperations(tx, updated, now);
  });
}

// ---------------------------------------------------------------- transitions

/**
 * Moves a booking along its state machine. SCHEDULED needs every blocker clear (payment fully verified, creative gate, eligibility, no open
 * incident, schedule recorded). LIVE only comes from an explicit activation confirmation (actual time and evidence note), inside the contracted dates,
 * with the same payment, creative, eligibility and incident checks re-run now. COMPLETED needs the end date passed and the report or evidence gate.
 * CANCELLED carries a reason and the financial handling decision and releases only future reserved periods.
 */
export async function transitionBooking(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<BookingOperations>> {
  const parsed = transitionSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  return runTransition(db, ctx, id, parsed.data, options, deps);
}

/** Cancellation by its own route and schema. Same code path as the CANCELLED transition. */
export async function cancelBooking(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<BookingOperations>> {
  const parsed = cancelSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  return runTransition(db, ctx, id, { target: "CANCELLED", ...parsed.data }, options, deps);
}

async function runTransition(db: Database, ctx: Ctx, id: string, d: TransitionInput, options: RequestOptions, deps: ReservationDeps): Promise<Replayable<BookingOperations>> {
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `booking.transition:${id}`, key, digest: payloadHash(`transition:${d.target}`, id, d) } : null;
  return transact(db, idem, now, deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))), async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const b = await lockedBooking(tx, id, d.expectedVersion);
    const from = b.status as BookingStatus;
    if (!canTransition(from, d.target)) {
      throw new AdminError("INVALID_TRANSITION", `A ${from.toLowerCase()} booking cannot become ${d.target.toLowerCase()}.`);
    }
    if (d.target === "CANCELLED") return cancelInTx(tx, ctx, b, d, now, options.requestId);

    // Lock the live invoice so a concurrent payment reversal waits for this decision (lock order: booking, then invoice).
    const issued = (await billingRepo.invoicesOfBooking(tx, id)).find((i) => i.state === "ISSUED");
    if (issued) await billingRepo.lockInvoice(tx, issued.id);
    // A new SCHEDULED or LIVE commitment must not race an incident being opened: share the per-placement incident lock, then count (inside blockers).
    if (d.target === "SCHEDULED" || d.target === "LIVE") await lockPlacementIncidentsShared(tx, await repo.placementIdsOf(tx, id));
    const blockers = await blockersFor(tx, b, d.target, now);
    if (blockers.length) throw blockedError(blockers);

    
    if (d.target === "LIVE") {
      const activatedAt = new Date(d.activatedAt);
      const fields: Record<string, string> = {};
      if (activatedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) fields.activatedAt = "The activation cannot be in the future";
      else if (!withinContract(accraToday(activatedAt), b.startDate, b.endDate)) fields.activatedAt = "The activation must fall inside the contracted dates";
      if (Object.keys(fields).length) throw invalid(fields);
      await repo.insertActivation(tx, { bookingId: id, activatedAt, confirmedBy: ctx.userId, evidenceNote: d.evidenceNote });
    }
    const updated = await bumpVersion(tx, b, { status: d.target });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "booking",
      entityId: id,
      action: d.target === "SCHEDULED" ? "BOOKING_SCHEDULED" : d.target === "LIVE" ? "BOOKING_ACTIVATED" : "BOOKING_COMPLETED",
      metadata: { from, to: d.target, version: updated.version, ...(d.target === "LIVE" ? { activatedAt: new Date(d.activatedAt).toISOString(), evidenceNoteGiven: true } : {}) },
      requestId: options.requestId,
    });
    return buildOperations(tx, updated, now);
  });
}

async function cancelInTx(tx: DbExecutor, ctx: Ctx, b: repo.BookingRow, d: Extract<TransitionInput, { target: "CANCELLED" }>, now: Date, requestId?: string): Promise<BookingOperations> {
  const handling = d.financialHandling;
  const hasAmount = d.amountPesewas !== null && d.amountPesewas !== undefined;
  const fields: Record<string, string> = {};
  if (handling === "NO_REFUND_DUE" && hasAmount) fields.amountPesewas = "No amount applies when no refund is due";
  if (handling !== "NO_REFUND_DUE" && !hasAmount) fields.amountPesewas = "Enter the refund or credit amount in pesewas";
  if (Object.keys(fields).length) throw invalid(fields);
  const amount = hasAmount ? BigInt(String(d.amountPesewas)) : null;
  // The issued invoice is locked unconditionally (booking lock first, then invoice) so a concurrent recordPayment serializes with this cancellation.
  const issued = (await billingRepo.invoicesOfBooking(tx, b.id)).find((i) => i.state === "ISSUED");
  if (issued) await billingRepo.lockInvoice(tx, issued.id);
  const net = (await paymentFacts(tx, b.id)).netPesewas;
  if (amount !== null && amount > net) throw invalid({ amountPesewas: "The amount cannot exceed the verified payments held net of refunds and credits" });
  const retained = handling === "NO_REFUND_DUE" && net > 0n;
  if (retained && d.retainFundsAcknowledged !== true) {
    throw invalid({ retainFundsAcknowledged: "Verified payments are still held. Choose a refund or credit, or acknowledge that the customer keeps no refund" });
  }
  // Only dates from tomorrow (Africa/Accra) are released. Today is in progress and stays committed with everything before it.
  const releaseFrom = lastDayToExclusive(accraToday(now));
  const summary = await releaseFutureCommitments(tx, b.id, releaseFrom);
  await repo.insertCancellation(tx, {
    bookingId: b.id,
    reason: d.reason,
    financialHandling: handling,
    amountPesewas: amount === null ? null : Number(amount),
    releaseFrom,
    releasedReservations: summary.released,
    keptReservations: summary.kept,
    cancelledBy: ctx.userId,
  });
  const updated = await bumpVersion(tx, b, { status: "CANCELLED", cancelledAt: now, cancellationEffectiveAt: now, cancellationReason: d.reason });
  await recordAuditEvent(tx, {
    actorType: "USER",
    actorId: ctx.userId,
    entityType: "booking",
    entityId: b.id,
    action: "BOOKING_CANCELLED",
    metadata: { from: b.status, financialHandling: handling, ...(amount !== null ? { amountPesewas: amount.toString() } : {}), ...(retained ? { retainedNetPesewas: net.toString(), retainAcknowledged: true } : {}), releaseFrom, released: summary.released, kept: summary.kept, split: summary.split, reasonGiven: true, version: updated.version },
    requestId,
  });
  return buildOperations(tx, updated, now);
}
