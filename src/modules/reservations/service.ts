import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isPlacementEligibleForCommitments } from "@/modules/inventory/service";
import { assertNoOpenIncident } from "@/modules/inventory/incident-guard";
import { issueInvoiceInTx, toInvoiceDto } from "@/modules/billing/service";
import * as billingRepo from "@/modules/billing/repo";
import { isUuid } from "@/modules/leads/query";
import { claimIdempotency, completeIdempotency, findIdempotency } from "@/modules/leads/repo";
import { CONDITIONAL_LABEL } from "@/modules/quotes/types";
import { accraToday, envelope } from "@/modules/quotes/dates";
import * as quoteRepo from "@/modules/quotes/repo";
import { expireDueQuotes, quoteDetail } from "@/modules/quotes/service";
import { quoteZodFields } from "@/modules/quotes/schema";
import { toMoney } from "@/modules/quotes/pricing";
import { confirmQuoteSchema, expireDueSchema, holdQuoteSchema, releaseQuoteSchema } from "./schema";
import {
  generateBookingReference,
  holdExpiry,
  IDEMPOTENCY_KEY_PATTERN,
  IDEMPOTENCY_TTL_MS,
  isExclusionViolation,
  isHoldLive,
  isRetryableTransactionError,
  payloadHash,
  pgCode,
  pgConstraint,
  pickUnits,
  sortedPlacementIds,
  sortLinesForLocking,
} from "./pure";
import * as repo from "./repo";
import type { BookingDto, ConfirmResult, ExpireDueResult, Replayable } from "./types";
import type { QuoteDetail } from "@/modules/quotes/types";

/**
 * Reservation engine (Release B4). The transaction here is the only arbiter of availability; the availability read is indicative.
 *
 * HOLD, one transaction: lock the quote, lock every sellable unit of the quote's placements in a fixed order
 * (placement, unit key, id), explicitly expire due HELD rows on those units (the exclusion constraint never uses NOW()),
 * recheck eligibility, pick free units per line, insert HELD rows with an explicit UTC expiry. Any shortfall or a 23P01
 * from the exclusion constraint rolls the whole transaction back: no partial hold remains.
 *
 * CONFIRM, one transaction: lock the quote, verify written acceptance, an unexpired complete HELD set and readiness, then
 * ACCEPT the quote, create exactly one booking with booking line snapshots and turn the same HELD rows into COMMITTED rows
 * (an in-place update, so there is no gap). An expired hold fails closed; dates are never silently re-reserved.
 *
 * B5: the same transaction also issues exactly one invoice for the booking, a snapshot of the accepted quote totals, terms and
 * tax labels (billing/service issueInvoiceInTx). Nothing is recalculated and no payment request is created. A repeated confirm
 * returns the same booking and the same invoice. A random-reference collision (23505 on booking or invoice reference) retries the transaction.
 */

type Ctx = Pick<StaffContext, "userId">;
export type ReservationDeps = { now?: Date; sleep?: (ms: number) => Promise<void> };
export type RequestOptions = { idempotencyKey?: string | null; requestId?: string };

const MAX_ATTEMPTS = 4;
const STALE = "This quote changed since you loaded it. Reload and try again.";
const ALTERNATE_HINT = "Nothing was held. Choose other dates or another placement, or enquire with Keryx about alternatives.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = () => new AdminError("NOT_FOUND", "Quote not found.");
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function availabilityConflict(fields: Record<string, string> = {}): AdminError {
  return new AdminError("AVAILABILITY_CONFLICT", "The requested capacity is no longer available. Nothing was held.", { ...fields, alternateEnquiry: ALTERNATE_HINT });
}

/** Fails closed with a typed validation error when a line has already ended (Africa/Accra date, end exclusive). Started lines are allowed. */
function assertLinesNotEnded(lines: Array<{ endDate: string }>, now: Date): void {
  const today = accraToday(now);
  const fields: Record<string, string> = {};
  for (const [i, l] of lines.entries()) if (l.endDate <= today) fields[`lines.${i}.endDate`] = "This line ends in the past";
  if (Object.keys(fields).length) throw invalid(fields);
}

export function parseKey(key: string | null | undefined): string | null {
  if (key === undefined || key === null || key === "") return null;
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) throw invalid({ idempotencyKey: "Send an Idempotency-Key header of 8 to 128 letters, digits, or - _ : ." });
  return key;
}

const LOST = Symbol("idempotency-lost");
export type Idem = { scope: string; key: string; digest: string };

async function replayOf<T>(db: Database, idem: Idem, now: Date): Promise<Replayable<T> | null> {
  const stored = await findIdempotency(db, idem.scope, idem.key, now);
  if (!stored) return null;
  if (stored.payloadHash !== idem.digest) throw new AdminError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used with a different request.");
  if (stored.responseCode === null) throw new AdminError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key is still being processed.");
  return { data: stored.responseJson as T, replayed: true };
}

/**
 * Runs `work` in one transaction with optional Idempotency-Key claim, bounded retries on serialization failure or deadlock,
 * and a typed conflict for 23P01. The stored response is the JSON the first call returned, so a replay is byte for byte the same.
 */
export async function transact<T>(db: Database, idem: Idem | null, now: Date, sleep: (ms: number) => Promise<void>, work: (tx: DbExecutor) => Promise<T>): Promise<Replayable<T>> {
  if (idem) {
    const existing = await replayOf<T>(db, idem, now);
    if (existing) return existing;
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await db.transaction(async (tx) => {
        let claimId: string | null = null;
        if (idem) {
          claimId = await claimIdempotency(tx, { scope: idem.scope, key: idem.key, payloadHash: idem.digest, now, expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS) });
          if (!claimId) return LOST;
        }
        const data = await work(tx);
        if (claimId) await completeIdempotency(tx, claimId, 200, JSON.parse(JSON.stringify(data)));
        return data;
      });
      if (out === LOST) {
        const winner = idem ? await replayOf<T>(db, idem, now) : null;
        if (winner) return winner;
        throw new AdminError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key is still being processed.");
      }
      return { data: out as T, replayed: false };
    } catch (error) {
      if (isExclusionViolation(error)) throw availabilityConflict();
      const retryable = isRetryableTransactionError(error) || (pgCode(error) === "23505" && ["booking_reference_key", "invoice_reference_key"].includes(pgConstraint(error) ?? ""));
      if (retryable && attempt < MAX_ATTEMPTS) {
        await sleep(10 * attempt + Math.floor(Math.random() * 15));
        continue;
      }
      throw error;
    }
  }
}

// ---------------------------------------------------------------- hold

/** Places a hold on every line of a SENT, non-conditional quote, atomically. Replays with the same Idempotency-Key return the first response. */
export async function holdQuote(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<QuoteDetail>> {
  const parsed = holdQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `quote.hold:${id}`, key, digest: payloadHash("hold", id, parsed.data) } : null;
  await expireDueQuotes(db, now, undefined, undefined, deps.sleep);
  return transact(db, idem, now, deps.sleep ?? defaultSleep, async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await quoteRepo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (q.status !== "SENT") throw new AdminError("INVALID_TRANSITION", `Only a sent quote can be held. This quote is ${q.status.toLowerCase()}.`);
    if (q.conditional) throw new AdminError("INVALID_TRANSITION", `This quote is ${CONDITIONAL_LABEL}. It cannot be held until every line is for an approved placement.`);
    if (!q.validUntil || !isHoldLive(q.validUntil, now)) throw new AdminError("INVALID_TRANSITION", "This quote is past its validity. Create a new revision.");
    const lines = await quoteRepo.linesOf(tx, id);
    if (lines.length === 0) throw new AdminError("INVALID_TRANSITION", "This quote has no lines.");
    assertLinesNotEnded(lines, now);
    if (lines.some((l) => l.placementId === null)) throw new AdminError("INVALID_TRANSITION", `This quote is ${CONDITIONAL_LABEL}. It cannot be held.`);
    const ordered = sortLinesForLocking(lines.map((l) => ({ ...l, placementId: l.placementId as string })));

    // Locks: units of every placement, in a fixed order. Everything after this point is serialized per unit.
    const placementIds = sortedPlacementIds(ordered.map((l) => l.placementId));
    const units = await repo.lockSellableUnits(tx, placementIds);
    await repo.expireHeldOnUnits(tx, units.map((u) => u.id), now);

    if ((await repo.lockHeldForQuote(tx, id)).length > 0) throw new AdminError("INVALID_TRANSITION", "This quote already has an active hold. Release it first to hold again.");

    for (const pid of placementIds) {
      if (!(await isPlacementEligibleForCommitments(tx, pid, now))) {
        throw new AdminError("INVENTORY_BLOCKED", "A placement on this quote is not eligible for new commitments (an approval may have expired or the placement is paused). Nothing was held.");
      }
    }
    // B5: an open incident on a placement blocks new holds for it.
    await assertNoOpenIncident(tx, placementIds, "Nothing was held.");

    const expiresAt = holdExpiry(now, q.holdDurationHours);
    const rows: repo.NewHeld[] = [];
    const lineIndex = new Map(lines.map((l, i) => [l.id, i]));
    for (const line of ordered) {
      const candidates = units.filter((u) => u.placementId === line.placementId);
      const busy = await repo.busyUnitIds(tx, candidates.map((u) => u.id), line.startDate, line.endDate);
      for (const r of rows) if (candidates.some((c) => c.id === r.inventoryUnitId) && r.startDate < line.endDate && r.endDate > line.startDate) busy.add(r.inventoryUnitId);
      const picked = pickUnits(candidates, busy, line.startDate, line.endDate, line.quantity);
      if (!picked) throw availabilityConflict({ [`lines.${lineIndex.get(line.id) ?? 0}`]: "Not enough free capacity for these dates" });
      for (const unitId of picked) rows.push({ inventoryUnitId: unitId, quoteLineId: line.id, startDate: line.startDate, endDate: line.endDate, holdExpiresAt: expiresAt });
    }
    await repo.insertHeld(tx, rows);
    const row = await quoteRepo.updateQuoteRow(tx, id, q.version, {});
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "quote",
      entityId: id,
      action: "QUOTE_HELD",
      metadata: { lines: lines.length, units: rows.length, holdHours: q.holdDurationHours, holdExpiresAt: expiresAt.toISOString(), version: row.version },
      requestId: options.requestId,
    });
    return quoteDetail(tx, id);
  });
}

// ---------------------------------------------------------------- release

/** Releases the quote's active hold (the quote stays SENT). Never touches committed reservations. */
export async function releaseQuoteHold(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<QuoteDetail>> {
  const parsed = releaseQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `quote.release:${id}`, key, digest: payloadHash("release", id, parsed.data) } : null;
  await expireDueQuotes(db, now, undefined, undefined, deps.sleep);
  return transact(db, idem, now, deps.sleep ?? defaultSleep, async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await quoteRepo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (q.status !== "SENT") throw new AdminError("INVALID_TRANSITION", "Only the hold of a sent quote can be released.");
    const released = await quoteRepo.releaseHeldRows(tx, id);
    if (released === 0) throw new AdminError("INVALID_TRANSITION", "This quote has no active hold.");
    const row = await quoteRepo.updateQuoteRow(tx, id, q.version, {});
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "quote", entityId: id, action: "QUOTE_HOLD_RELEASED", metadata: { releasedHolds: released, version: row.version }, requestId: options.requestId });
    return quoteDetail(tx, id);
  });
}

// ---------------------------------------------------------------- confirm

export async function bookingView(executor: DbExecutor, b: repo.BookingRow): Promise<BookingDto> {
  const lines = await repo.bookingLinesOf(executor, b.id);
  const keys = await repo.committedUnitKeys(executor, lines.map((l) => l.id));
  return {
    id: b.id,
    reference: b.reference,
    quoteId: b.quoteId,
    organizationId: b.organizationId,
    status: b.status,
    startDate: b.startDate,
    endDate: b.endDate,
    confirmedAt: b.confirmedAt,
    lines: lines.map((l) => ({
      id: l.id,
      quoteLineId: l.quoteLineId,
      placementId: l.placementId,
      startDate: l.startDate,
      endDate: l.endDate,
      bookedQuantity: l.bookedQuantity,
      unitKeys: keys.filter((k) => k.bookingLineId === l.id).map((k) => k.unitKey),
      unitRatePesewas: toMoney(l.unitRatePesewas),
      mediaPesewas: toMoney(l.mediaPesewas),
      productionPesewas: toMoney(l.productionPesewas),
      discountPesewas: toMoney(l.discountPesewas),
      taxPesewas: toMoney(l.taxPesewas),
      amountPesewas: toMoney(l.amountPesewas),
      currency: l.currency,
      scheduleSnapshot: l.scheduleSnapshot,
    })),
  };
}

/** The booking created from a quote, or null (staff view, for the quote page). */
export async function getBookingForQuote(db: Database, ctx: Ctx, quoteId: string): Promise<BookingDto | null> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(quoteId)) return null;
  const row = await repo.findBookingByQuote(db, quoteId);
  return row ? bookingView(db, row) : null;
}

/**
 * Records the documented written acceptance and atomically converts the quote's HELD set into a booking.
 * Fails closed when the hold is missing, incomplete or expired. Repeating the identical confirm (every acceptance field) returns the existing booking; different acceptance data is refused.
 */
export async function confirmQuote(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: ReservationDeps = {}): Promise<Replayable<ConfirmResult>> {
  const parsed = confirmQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const receivedAt = new Date(d.acceptanceReceivedAt);
  const idem = key ? { scope: `quote.confirm:${id}`, key, digest: payloadHash("confirm", id, d) } : null;
  await expireDueQuotes(db, now, undefined, undefined, deps.sleep);
  return transact(db, idem, now, deps.sleep ?? defaultSleep, async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await quoteRepo.lockQuote(tx, id);
    if (!q) throw notFound();

    // Identical repeat: the quote is already accepted with a booking. Same proof returns it, different proof is refused.
    if (q.status === "ACCEPTED") {
      const existing = await repo.findBookingByQuote(tx, id);
      const same =
        q.termsVersion === d.termsVersion &&
        q.contractRef === d.contractRef &&
        q.acceptanceReceivedAt?.getTime() === receivedAt.getTime() &&
        (q.acceptanceNote ?? null) === (d.note || null);
      if (existing && same) {
        // Bookings confirmed before B5 have no invoice yet: issue it now, once (the partial unique index keeps it single).
        let invoices = await billingRepo.invoicesOfBooking(tx, existing.id);
        if (invoices.length === 0) {
          const row = await issueInvoiceInTx(tx, { ctx, bookingId: existing.id, quote: q, lines: await quoteRepo.linesOf(tx, id), now, requestId: options.requestId });
          invoices = [row];
        }
        const current = invoices.find((i) => i.state === "ISSUED") ?? invoices[0]!;
        return { booking: await bookingView(tx, existing), quote: await quoteDetail(tx, id), invoice: toInvoiceDto(current) };
      }
      throw new AdminError("INVALID_TRANSITION", "This quote is already accepted with different acceptance details.");
    }
    if (q.status !== "SENT") throw new AdminError("INVALID_TRANSITION", `Only a sent quote can be confirmed. This quote is ${q.status.toLowerCase()}.`);
    if (q.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (q.conditional) throw new AdminError("INVALID_TRANSITION", `This quote is ${CONDITIONAL_LABEL}. It cannot be confirmed.`);
    if (!q.validUntil || !isHoldLive(q.validUntil, now)) throw new AdminError("INVALID_TRANSITION", "This quote is past its validity. Create a new revision.");
    const fields: Record<string, string> = {};
    if (receivedAt.getTime() > now.getTime()) fields.acceptanceReceivedAt = "The acceptance cannot be received in the future";
    else if (q.sentAt && receivedAt.getTime() < q.sentAt.getTime()) fields.acceptanceReceivedAt = "The acceptance cannot be received before the quote was sent";
    if (Object.keys(fields).length) throw invalid(fields);
    const org = await quoteRepo.findOrganization(tx, q.organizationId);
    if (!org || org.lifecycle !== "ACTIVE") throw invalid({ organizationId: "The organization is not active" });

    const lines = await quoteRepo.linesOf(tx, id);
    if (lines.length === 0 || lines.some((l) => l.placementId === null)) throw new AdminError("INVALID_TRANSITION", `This quote is ${CONDITIONAL_LABEL}. It cannot be confirmed.`);
    // Lines that already started may still be confirmed (a live hold was placed while they had not ended). Lines that ended may not.
    assertLinesNotEnded(lines, now);
    const heldRows = await repo.lockHeldForQuote(tx, id);

    // Fail closed: every line needs exactly its quantity of unexpired HELD rows for its own dates.
    const expired = new AdminError("HOLD_REQUIRED", "There is no complete, unexpired hold for this quote. Nothing was confirmed and no dates were reserved. Place a new hold, which re-checks availability.");
    for (const line of lines) {
      const mine = heldRows.filter((h) => h.quoteLineId === line.id);
      if (mine.length !== line.quantity) throw expired;
      if (mine.some((h) => !h.holdExpiresAt || !isHoldLive(h.holdExpiresAt, now) || h.startDate !== line.startDate || h.endDate !== line.endDate)) throw expired;
    }
    if (heldRows.some((h) => !lines.some((l) => l.id === h.quoteLineId))) throw expired;

    // Readiness re-verified at the moment of commitment.
    for (const pid of sortedPlacementIds(lines.map((l) => l.placementId as string))) {
      if (!(await isPlacementEligibleForCommitments(tx, pid, now))) {
        throw new AdminError("INVENTORY_BLOCKED", "A placement on this quote is no longer eligible for commitments. Nothing was confirmed. The hold stays until it expires or is released.");
      }
    }
    await assertNoOpenIncident(tx, sortedPlacementIds(lines.map((l) => l.placementId as string)), "Nothing was confirmed. The hold stays until it expires or is released.");

    const accepted = await quoteRepo.updateQuoteRow(tx, id, q.version, {
      status: "ACCEPTED",
      acceptedAt: now,
      acceptedBy: ctx.userId,
      termsVersion: d.termsVersion,
      contractRef: d.contractRef,
      acceptanceReceivedAt: receivedAt,
      acceptanceNote: d.note || null,
    });
    if (!accepted) throw new AdminError("VERSION_CONFLICT", STALE);

    const window = envelope(lines)!;
    const created = await repo.insertBooking(tx, {
      quoteId: id,
      organizationId: q.organizationId,
      reference: generateBookingReference(),
      status: "CONFIRMED",
      startDate: window.startDate,
      endDate: window.endDate,
      confirmedAt: now,
      createdBy: ctx.userId,
    });
    const schedules = await repo.placementSchedules(tx, [...new Set(lines.map((l) => l.placementId as string))]);
    for (const line of lines) {
      const units = heldRows.filter((h) => h.quoteLineId === line.id);
      const bl = await repo.insertBookingLine(tx, {
        bookingId: created.id,
        quoteLineId: line.id,
        placementId: line.placementId as string,
        startDate: line.startDate,
        endDate: line.endDate,
        bookedQuantity: line.quantity,
        unitRatePesewas: line.unitRatePesewas,
        mediaPesewas: line.mediaPesewas,
        productionPesewas: line.productionPesewas,
        discountPesewas: line.discountPesewas,
        taxPesewas: line.taxPesewas,
        amountPesewas: line.amountPesewas,
        scheduleSnapshot: { source: "confirmed quote line", placement: schedules.get(line.placementId as string) ?? null, scope: line.scopeSnapshot, units: units.map((u) => u.unitKey).sort(), confirmedAt: now.toISOString() },
      });
      for (const u of units) await repo.commitHeld(tx, u.id, bl.id);
    }
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "quote",
      entityId: id,
      action: "QUOTE_ACCEPTED",
      metadata: { bookingId: created.id, lines: lines.length, units: heldRows.length, totalPesewas: q.totalPesewas, revision: q.revision, hasWrittenProof: true, version: accepted.version },
      requestId: options.requestId,
    });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "booking",
      entityId: created.id,
      action: "BOOKING_CONFIRMED",
      metadata: { quoteId: id, lines: lines.length, units: heldRows.length, startDate: window.startDate, endDate: window.endDate },
      requestId: options.requestId,
    });
    // B5: exactly one invoice, same transaction. Totals and terms are copied from the accepted quote row just written.
    const invoiceRow = await issueInvoiceInTx(tx, { ctx, bookingId: created.id, quote: accepted, lines, now, requestId: options.requestId });
    return { booking: await bookingView(tx, created), quote: await quoteDetail(tx, id), invoice: toInvoiceDto(invoiceRow) };
  });
}

// ---------------------------------------------------------------- expiry

/** Admin action: expires due quotes and holds now. Bounded, counts only. */
export async function expireDueHoldsAction(db: Database, ctx: Ctx, input: unknown = {}, requestId?: string, deps: ReservationDeps = {}): Promise<ExpireDueResult> {
  const parsed = expireDueSchema.safeParse(input ?? {});
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const result = await expireDueQuotes(db, deps.now ?? new Date(), parsed.data.limit ?? 100, requestId, deps.sleep);
  if (result.expired + result.releasedHolds + result.expiredHolds > 0) {
    await db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      await recordAuditEvent(tx, {
        actorType: "USER",
        actorId: ctx.userId,
        entityType: "reservation_sweep",
        entityId: ctx.userId,
        action: "HOLDS_EXPIRED_BY_ADMIN",
        metadata: { expiredQuotes: result.expired, releasedHolds: result.releasedHolds, expiredHolds: result.expiredHolds },
        requestId,
      });
    });
  }
  return { expiredQuotes: result.expired, releasedHolds: result.releasedHolds, expiredHolds: result.expiredHolds };
}

/** Cron entry: the same bounded sweep without a staff context. The route authenticates with CRON_SECRET first. */
export async function expireDueHoldsSystem(db: Database, now: Date, limit: number, requestId?: string, sleep?: (ms: number) => Promise<void>): Promise<ExpireDueResult> {
  const r = await expireDueQuotes(db, now, limit, requestId, sleep);
  return { expiredQuotes: r.expired, releasedHolds: r.releasedHolds, expiredHolds: r.expiredHolds };
}
