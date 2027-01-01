import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import { reportEvidenceForBooking } from "@/modules/bookings/ports";
import type { StaffContext } from "@/modules/identity/access";
import { accraToday } from "@/modules/inventory/dates";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import { payloadHash } from "@/modules/reservations/pure";
import { parseKey, transact, type RequestOptions } from "@/modules/reservations/service";
import type { Replayable } from "@/modules/reservations/types";
import { calculateStatement, maskReference, monthPeriod } from "./calculator";
import * as repo from "./repo";
import { approveSettlementSchema, createAgreementSchema, createSettlementSchema, listSettlementsSchema, newRevisionSchema, previewSettlementSchema, recomputeSettlementSchema, recordPayoutSchema } from "./schema";
import type {
  AgreementDto,
  AgreementInput,
  BookingInput,
  CalculatorResult,
  CreateSettlementResult,
  PayoutDto,
  ReportReconciliation,
  SettlementDetail,
  SettlementDto,
  SettlementSnapshot,
  StatementPreview,
} from "./types";

/**
 * Host statements (Release B10, ADR 0013). Staff only (ADMIN), re-authorized inside every transaction. Nothing here moves money: a payout is a
 * manual record of a transfer made outside the system. A revision is paid net of earlier payouts for the same month. Hosts have no login and no email is sent.
 *
 * Lifecycle: a DRAFT is recomputable. APPROVED snapshots every input (agreement, calculation, report reconciliation, hash) and is frozen by a database
 * trigger. PAID adds the manual payout record. A correction is a new revision that references the previous one. A blocked calculation never creates
 * or changes a row: the blockers are returned instead. Audit rows carry ids, codes, amounts and the input hash, never payment references or free text.
 *
 * Lock order: site row (agreements, creation, revisions), then the settlement row. Approve and payout take only the settlement row.
 */

type Ctx = Pick<StaffContext, "userId">;
export type SettlementDeps = { now?: Date; sleep?: (ms: number) => Promise<void> };

const STALE = "This statement changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = () => new AdminError("NOT_FOUND", "Statement not found.");
const siteNotFound = () => new AdminError("NOT_FOUND", "Site not found.");
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toSettlementDto(r: repo.SettlementRow, siteName: string | null = null): SettlementDto {
  return {
    id: r.id,
    siteId: r.siteId,
    siteName,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    revision: r.revision,
    supersedesId: r.supersedesId,
    status: r.status,
    shareBps: r.shareBps,
    attributableReceiptsPesewas: String(r.attributableReceiptsPesewas),
    amountDuePesewas: String(r.amountDuePesewas),
    allocationMethod: r.allocationMethod,
    hostAgreementId: r.hostAgreementId,
    inputHash: r.inputHash,
    calculatorVersion: r.calculatorVersion,
    approvedBy: r.approvedBy,
    approvedAt: iso(r.approvedAt),
    paidAt: iso(r.paidAt),
    createdAt: r.createdAt.toISOString(),
    version: r.version,
  };
}

export function toAgreementDto(a: repo.AgreementRow): AgreementDto {
  return { ...repo.toAgreementInput(a), siteId: a.siteId, createdBy: a.createdBy, createdAt: a.createdAt.toISOString() };
}

function toPayoutDto(p: repo.PayoutRow): PayoutDto {
  return { id: p.id, method: p.method, externalReferenceMasked: maskReference(p.externalReference), paidOn: p.paidOn, amountPesewas: String(p.amountPesewas), partialReason: p.partialReason, recordedBy: p.recordedBy, createdAt: p.createdAt.toISOString() };
}

const blockedError = (calc: CalculatorResult, message = "This statement cannot be created or approved yet. Nothing was changed."): AdminError => {
  const fields: Record<string, string> = {};
  for (const b of calc.blockers) fields[b.bookingId ? `${b.code}:${b.bookingId}` : b.code] = b.message;
  return new AdminError("TRANSITION_BLOCKED", message, fields);
};

// ---------------------------------------------------------------- calculation

type Computed = {
  site: { id: string; internalName: string; publicTitle: string };
  agreement: repo.AgreementRow | null;
  calculation: CalculatorResult;
  reports: ReportReconciliation[];
  agreementInput: AgreementInput | null;
};

async function reportReconciliation(executor: DbExecutor, bookings: BookingInput[], calc: CalculatorResult): Promise<ReportReconciliation[]> {
  const ids = new Set<string>([...calc.breakdown.map((r) => r.bookingId), ...calc.exclusions.map((e) => e.bookingId)]);
  const out: ReportReconciliation[] = [];
  for (const b of [...bookings].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    if (!ids.has(b.id)) continue;
    const gate = await reportEvidenceForBooking(executor, b.id);
    out.push({ bookingId: b.id, bookingReference: b.reference, source: gate.source === "MODULE" ? "MODULE" : gate.source === "EXCEPTION" ? "EXCEPTION" : "NONE", message: gate.message, recordedAt: gate.recordedAt ? gate.recordedAt.toISOString() : null });
  }
  return out;
}

/** Reads the current facts and runs the pure calculator. Reads only. Delivery data never enters the arithmetic. */
async function compute(executor: DbExecutor, site: Computed["site"], month: string): Promise<Computed> {
  const { periodStart, periodEnd } = monthPeriod(month);
  const agreement = repo.pickAgreement(await repo.agreementsOfSite(executor, site.id), periodStart, periodEnd);
  const bookings = await repo.loadBookingInputs(executor, site.id);
  const agreementInput = agreement ? repo.toAgreementInput(agreement) : null;
  const calculation = calculateStatement({ siteId: site.id, periodStart, periodEnd, agreement: agreementInput, bookings });
  return { site, agreement, calculation, reports: await reportReconciliation(executor, bookings, calculation), agreementInput };
}

const monthOf = (periodStart: string): string => periodStart.slice(0, 7);

function snapshotOf(c: Computed, now: Date, extra: { revisionReason?: string } = {}): SettlementSnapshot {
  return { calculation: c.calculation, site: c.site, agreement: c.agreementInput, reports: c.reports, computedAt: now.toISOString(), ...extra };
}

function rowValues(c: Computed) {
  const calc = c.calculation;
  if (calc.status !== "OK" || calc.shareBps === null || calc.sharePesewas === null || !c.agreement) throw new Error("only an unblocked calculation can be stored");
  return {
    hostAgreementId: c.agreement.id,
    shareBps: calc.shareBps,
    allocationMethod: c.agreement.allocationMethod,
    attributableReceiptsPesewas: Number(calc.shareBasePesewas),
    amountDuePesewas: Number(calc.sharePesewas),
    inputHash: calc.inputHash,
    calculatorVersion: calc.calculatorVersion,
  };
}

async function previewOf(executor: DbExecutor, site: Computed["site"], month: string): Promise<{ preview: StatementPreview; computed: Computed }> {
  const computed = await compute(executor, site, month);
  const { periodStart, periodEnd } = monthPeriod(month);
  const existing = (await repo.revisionsOf(executor, site.id, periodStart, periodEnd)).map((r) => ({ id: r.id, revision: r.revision, status: r.status }));
  return { computed, preview: { site, period: month, existing, calculation: computed.calculation, agreement: computed.agreementInput, reports: computed.reports } };
}

/** Staff read: what a statement for this site and month would contain, with blockers. Writes nothing. */
export async function previewSettlement(db: Database, ctx: Ctx, input: unknown): Promise<StatementPreview> {
  const parsed = previewSettlementSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const site = await repo.findSite(tx, parsed.data.siteId);
    if (!site) throw siteNotFound();
    return (await previewOf(tx, site, parsed.data.period)).preview;
  });
}

// ---------------------------------------------------------------- agreements

export async function listAgreements(db: Database, ctx: Ctx, siteId: string): Promise<AgreementDto[]> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(siteId)) throw siteNotFound();
  if (!(await repo.findSite(db, siteId))) throw siteNotFound();
  return (await repo.agreementsOfSite(db, siteId)).map(toAgreementDto);
}

/**
 * Records a new host agreement version for a site. Versions are append-only (database trigger), so an agreement used by an approved statement
 * is never edited. There is no default: the founder enters the share from the signed agreement, and `signedConfirmed` is an explicit confirmation.
 */
export async function createAgreement(db: Database, ctx: Ctx, siteId: string, input: unknown, requestId?: string): Promise<AgreementDto> {
  const parsed = createAgreementSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(siteId)) throw siteNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    if (!(await repo.lockSite(tx, siteId))) throw siteNotFound();
    const version = await repo.nextAgreementVersion(tx, siteId);
    const row = await repo.insertAgreement(tx, {
      siteId,
      version,
      shareBps: d.shareBps,
      effectiveFrom: d.effectiveFrom,
      effectiveTo: d.effectiveTo ?? null,
      agreementReference: d.agreementReference,
      signedOn: d.signedOn,
      signedConfirmed: d.signedConfirmed,
      allocationMethod: d.allocationMethod,
      createdBy: ctx.userId,
    });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "host_agreement",
      entityId: row.id,
      action: "HOST_AGREEMENT_RECORDED",
      metadata: { siteId, version, shareBps: d.shareBps, signedConfirmed: d.signedConfirmed, effectiveFrom: d.effectiveFrom, ...(d.effectiveTo ? { effectiveTo: d.effectiveTo } : {}) },
      requestId,
    });
    return toAgreementDto(row);
  });
}

// ---------------------------------------------------------------- create, recompute, revision

/**
 * Creates revision 1 of the statement for a site and month as a DRAFT. A blocked calculation creates nothing and returns its blockers.
 * A second statement for the same period is refused: open the existing one, or correct an approved one with a new revision.
 */
export async function createSettlement(db: Database, ctx: Ctx, input: unknown, options: RequestOptions = {}, deps: SettlementDeps = {}): Promise<Replayable<CreateSettlementResult>> {
  const parsed = createSettlementSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `settlement.create:${ctx.userId}`, key, digest: payloadHash("settlement.create", d.siteId, d) } : null;
  return transact(db, idem, now, deps.sleep ?? defaultSleep, async (tx): Promise<CreateSettlementResult> => {
    await assertActiveAdmin(tx, ctx);
    const site = await repo.lockSite(tx, d.siteId);
    if (!site) throw siteNotFound();
    const { periodStart, periodEnd } = monthPeriod(d.period);
    const { computed, preview } = await previewOf(tx, site, d.period);
    if (preview.existing.length > 0) {
      throw new AdminError("INVALID_TRANSITION", `A statement already exists for this site and month (revision ${preview.existing.at(-1)!.revision}). Open it, or create a correction revision from an approved statement.`);
    }
    if (computed.calculation.status === "BLOCKED") return { created: false, settlement: null, preview };
    const row = await repo.insertSettlement(tx, { siteId: site.id, periodStart, periodEnd, revision: 1, status: "DRAFT", ...rowValues(computed), snapshot: snapshotOf(computed, now), createdBy: ctx.userId });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "settlement",
      entityId: row.id,
      action: "SETTLEMENT_DRAFT_CREATED",
      metadata: { siteId: site.id, period: d.period, revision: 1, shareBps: row.shareBps, amountDuePesewas: String(row.amountDuePesewas), inputHash: row.inputHash!, calculatorVersion: row.calculatorVersion! },
      requestId: options.requestId,
    });
    return { created: true, settlement: toSettlementDto(row, site.internalName), preview };
  });
}

/** Recomputes a DRAFT from current facts. A blocked result changes nothing and is returned as TRANSITION_BLOCKED. */
export async function recomputeSettlement(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: SettlementDeps = {}): Promise<SettlementDetail> {
  const parsed = recomputeSettlementSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const now = deps.now ?? new Date();
  await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const row = await repo.lockSettlement(tx, id);
    if (!row) throw notFound();
    if (row.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (row.status !== "DRAFT") throw new AdminError("INVALID_TRANSITION", `This statement is ${row.status.toLowerCase()} and cannot be recomputed. Create a correction revision instead.`);
    const site = await repo.findSite(tx, row.siteId);
    if (!site) throw siteNotFound();
    const computed = await compute(tx, site, monthOf(row.periodStart));
    if (computed.calculation.status === "BLOCKED") throw blockedError(computed.calculation, "The statement is blocked with current data. The draft was not changed.");
    const prior = (row.snapshot as SettlementSnapshot | null)?.revisionReason;
    const updated = await repo.updateSettlement(tx, id, row.version, { ...rowValues(computed), snapshot: snapshotOf(computed, now, prior ? { revisionReason: prior } : {}) });
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "settlement",
      entityId: id,
      action: "SETTLEMENT_RECOMPUTED",
      metadata: { revision: row.revision, amountDuePesewas: String(updated.amountDuePesewas), inputHash: updated.inputHash!, changed: updated.inputHash !== row.inputHash, version: updated.version },
      requestId,
    });
  });
  return getSettlement(db, ctx, id);
}

/** Creates the next revision (a DRAFT) of an APPROVED or PAID statement. History is never edited: the new row references the one it corrects. */
export async function createRevision(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: SettlementDeps = {}): Promise<SettlementDetail> {
  const parsed = newRevisionSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const now = deps.now ?? new Date();
  const createdId = await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const first = await repo.findSettlement(tx, id);
    if (!first) throw notFound();
    const site = await repo.lockSite(tx, first.siteId);
    if (!site) throw siteNotFound();
    const revisions = await repo.revisionsOf(tx, first.siteId, first.periodStart, first.periodEnd);
    const latest = revisions.at(-1)!;
    if (latest.id !== id) throw new AdminError("INVALID_TRANSITION", `Revision ${latest.revision} already exists for this period. Correct that one.`);
    if (latest.status === "DRAFT") throw new AdminError("INVALID_TRANSITION", "A draft is corrected by recomputing it. Only an approved or paid statement gets a new revision.");
    const computed = await compute(tx, site, monthOf(first.periodStart));
    if (computed.calculation.status === "BLOCKED") throw blockedError(computed.calculation, "The correction is blocked with current data. No revision was created.");
    const row = await repo.insertSettlement(tx, {
      siteId: site.id,
      periodStart: first.periodStart,
      periodEnd: first.periodEnd,
      revision: latest.revision + 1,
      supersedesId: latest.id,
      status: "DRAFT",
      ...rowValues(computed),
      snapshot: snapshotOf(computed, now, { revisionReason: parsed.data.reason }),
      createdBy: ctx.userId,
    });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "settlement",
      entityId: row.id,
      action: "SETTLEMENT_REVISION_CREATED",
      metadata: { siteId: site.id, revision: row.revision, supersedesId: latest.id, reasonGiven: true, amountDuePesewas: String(row.amountDuePesewas), inputHash: row.inputHash! },
      requestId,
    });
    return row.id;
  });
  return getSettlement(db, ctx, createdId);
}

// ---------------------------------------------------------------- approve

/**
 * Approves a DRAFT: row lock, expectedVersion, then a fresh calculation inside the lock. Approval is refused when the calculation is blocked
 * (missing, unsigned or expired agreement, negative net, invoice mismatch) or when the inputs changed since the draft was computed (hash), so the
 * reviewer always approves exactly the numbers they saw. The snapshot stored with the approved row is never touched again (database trigger).
 * There is no dispute incident type in the data model, so no dispute check exists (ADR 0013).
 */
export async function approveSettlement(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: SettlementDeps = {}): Promise<Replayable<SettlementDto>> {
  const parsed = approveSettlementSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  const idem = key ? { scope: `settlement.approve:${id}`, key, digest: payloadHash("settlement.approve", id, d) } : null;
  return transact(db, idem, now, deps.sleep ?? defaultSleep, async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const row = await repo.lockSettlement(tx, id);
    if (!row) throw notFound();
    if (row.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (row.status !== "DRAFT") throw new AdminError("INVALID_TRANSITION", `This statement is already ${row.status.toLowerCase()}.`);
    if (row.periodEnd > accraToday(now)) throw new AdminError("TRANSITION_BLOCKED", "The statement period has not ended yet. Nothing was approved.", { period: "Approve after the month has ended, so every receipt of the month is in." });
    const site = await repo.findSite(tx, row.siteId);
    if (!site) throw siteNotFound();
    const computed = await compute(tx, site, monthOf(row.periodStart));
    if (computed.calculation.status === "BLOCKED") throw blockedError(computed.calculation);
    if (computed.calculation.inputHash !== row.inputHash || computed.calculation.inputHash !== d.expectedInputHash) {
      throw new AdminError("TRANSITION_BLOCKED", "The inputs changed since this draft was computed. Nothing was approved.", { inputs: "Recompute the draft, review the new figures, then approve." });
    }
    // REPORTED payments are not counted and never block, but approving over them needs an explicit acknowledgement (ADR 0014).
    const reportedPayments = computed.calculation.warnings.filter((w) => w.code === "PAYMENT_AWAITING_VERIFICATION").length;
    if (reportedPayments > 0 && d.acknowledgeReportedPayments !== true) {
      throw new AdminError("TRANSITION_BLOCKED", "Reported payments are awaiting verification. Nothing was approved.", { reportedPayments: "Verify or reject them, or confirm that you approve without them." });
    }
    const prior = (row.snapshot as SettlementSnapshot | null)?.revisionReason;
    const updated = await repo.updateSettlement(tx, id, row.version, {
      ...rowValues(computed),
      status: "APPROVED",
      approvedBy: ctx.userId,
      approvedAt: now,
      snapshot: snapshotOf(computed, now, prior ? { revisionReason: prior } : {}),
    });
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "settlement",
      entityId: id,
      action: "SETTLEMENT_APPROVED",
      metadata: { siteId: row.siteId, revision: row.revision, hostAgreementId: updated.hostAgreementId!, shareBps: updated.shareBps, amountDuePesewas: String(updated.amountDuePesewas), inputHash: updated.inputHash!, calculatorVersion: updated.calculatorVersion!, includedPayments: computed.calculation.includedPaymentIds.length, reportedPaymentsAcknowledged: reportedPayments, netRemainingPesewas: (BigInt(updated.amountDuePesewas) - (await repo.previouslyPaid(tx, updated))).toString(), version: updated.version },
      requestId: options.requestId,
    });
    return toSettlementDto(updated, site.internalName);
  });
}

// ---------------------------------------------------------------- payout

/**
 * Records the manual payout of an APPROVED statement and moves it to PAID. Nothing is transferred: the founder paid outside the system and enters
 * the method, reference and date. The amount equals the approved amount, or is lower with a written reason. The external reference is stored in the
 * append-only payout row and never audited or logged.
 */
export async function recordPayout(db: Database, ctx: Ctx, id: string, input: unknown, options: RequestOptions = {}, deps: SettlementDeps = {}): Promise<Replayable<SettlementDetail>> {
  const parsed = recordPayoutSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const key = parseKey(options.idempotencyKey);
  const now = deps.now ?? new Date();
  if (d.paidOn > accraToday(now)) throw invalid({ paidOn: "The payout date cannot be in the future" });
  const idem = key ? { scope: `settlement.payout:${id}`, key, digest: payloadHash("settlement.payout", id, { ...d, amountPesewas: d.amountPesewas.toString() }) } : null;
  const done = await transact(db, idem, now, deps.sleep ?? defaultSleep, async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const row = await repo.lockSettlement(tx, id);
    if (!row) throw notFound();
    if (row.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (row.status !== "APPROVED") throw new AdminError("INVALID_TRANSITION", row.status === "PAID" ? "A payout is already recorded for this statement." : "Approve the statement before recording a payout.");
    // A correction revision is paid net of what earlier revisions of the same month already paid, so a manual payout cannot double-pay.
    const paidBefore = await repo.previouslyPaid(tx, row);
    const due = BigInt(row.amountDuePesewas) - paidBefore;
    if (due <= 0n) throw new AdminError("INVALID_TRANSITION", "Nothing remains to pay on this statement (the amount due is zero or already paid by an earlier revision), so there is no payout to record. It stays approved.");
    if (d.amountPesewas > due) throw invalid({ amountPesewas: "The payout cannot exceed the amount still due" });
    const partial = d.amountPesewas < due;
    const reason = d.partialReason?.trim() ?? "";
    if (partial && !reason) throw invalid({ partialReason: "Explain why the payout is less than the amount still due" });
    const payout = await repo.insertPayout(tx, { settlementId: id, method: d.method, externalReference: d.externalReference, paidOn: d.paidOn, amountPesewas: Number(d.amountPesewas), partialReason: partial ? reason : null, recordedBy: ctx.userId });
    const updated = await repo.updateSettlement(tx, id, row.version, { status: "PAID", manualPaidRef: maskReference(d.externalReference), paidAt: now });
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "settlement",
      entityId: id,
      action: "SETTLEMENT_PAYOUT_RECORDED",
      metadata: { siteId: row.siteId, revision: row.revision, payoutId: payout.id, method: d.method, amountPesewas: d.amountPesewas.toString(), approvedAmountPesewas: String(row.amountDuePesewas), previouslyPaidPesewas: paidBefore.toString(), netRemainingPesewas: due.toString(), partial, paidOn: d.paidOn, referenceTail: maskReference(d.externalReference), version: updated.version },
      requestId: options.requestId,
    });
    return updated.id;
  });
  return { data: await getSettlement(db, ctx, done.data), replayed: done.replayed };
}

// ---------------------------------------------------------------- reads

export async function listSettlementsAdmin(db: Database, ctx: Ctx, query: unknown): Promise<SettlementDto[]> {
  const parsed = listSettlementsSchema.safeParse(query);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const f = parsed.data;
  const rows = await repo.listSettlements(db, { siteId: f.siteId, periodStart: f.period ? monthPeriod(f.period).periodStart : undefined, status: f.status, limit: f.limit ?? 100 });
  const names = await repo.sitesByIds(db, [...new Set(rows.map((r) => r.siteId))]);
  return rows.map((r) => toSettlementDto(r, names.get(r.siteId)?.internalName ?? null));
}

/** Staff read of one statement with its frozen snapshot, payout, revision chain, audit timeline and, for a draft, whether current inputs differ. */
export async function getSettlement(db: Database, ctx: Ctx, id: string): Promise<SettlementDetail> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  return db.transaction(async (tx) => {
    const row = await repo.findSettlement(tx, id);
    if (!row) throw notFound();
    const site = await repo.findSite(tx, row.siteId);
    const [payout, paidBefore, revisions, timeline, agreement] = await Promise.all([
      repo.payoutOf(tx, id),
      repo.previouslyPaid(tx, row),
      repo.revisionsOf(tx, row.siteId, row.periodStart, row.periodEnd),
      repo.timelineOf(tx, id),
      row.hostAgreementId ? repo.findAgreement(tx, row.hostAgreementId) : Promise.resolve(null),
    ]);
    let live: SettlementDetail["live"] = null;
    if (row.status === "DRAFT" && site) {
      const c = await compute(tx, site, monthOf(row.periodStart));
      live = { inputHash: c.calculation.inputHash, status: c.calculation.status, blockers: c.calculation.blockers, reportedPayments: c.calculation.warnings.filter((w) => w.code === "PAYMENT_AWAITING_VERIFICATION").length, stale: c.calculation.inputHash !== row.inputHash };
    }
    return {
      settlement: toSettlementDto(row, site?.internalName ?? null),
      snapshot: (row.snapshot as SettlementSnapshot | null) ?? null,
      agreement: agreement ? toAgreementDto(agreement) : null,
      payout: payout ? toPayoutDto(payout) : null,
      previouslyPaidPesewas: paidBefore.toString(),
      netRemainingPesewas: (BigInt(row.amountDuePesewas) - paidBefore).toString(),
      live,
      revisions: revisions.map((r) => ({ id: r.id, revision: r.revision, status: r.status, amountDuePesewas: String(r.amountDuePesewas) })),
      timeline: timeline.map((t) => ({ id: t.id, action: t.action, actorId: t.actorId, metadata: t.metadata, occurredAt: t.occurredAt.toISOString() })),
    };
  });
}

/** Audits and returns the statement for a download. Staff only, like every read. */
export async function prepareDownload(db: Database, ctx: Ctx, id: string, format: "html" | "csv", requestId?: string): Promise<SettlementDetail> {
  const detail = await getSettlement(db, ctx, id);
  await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "settlement", entityId: id, action: "SETTLEMENT_DOWNLOADED", metadata: { format, status: detail.settlement.status, revision: detail.settlement.revision }, requestId });
  });
  return detail;
}
