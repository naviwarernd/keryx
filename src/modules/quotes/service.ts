import "server-only";
import type { z } from "zod";
import type { Database, DbExecutor } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isPlacementEligibleForCommitments } from "@/modules/inventory/service";
import { expireDueHeld, lockUnitsOfQuotes } from "@/modules/reservations/repo";
import { isRetryableTransactionError } from "@/modules/reservations/pure";
import { isUuid } from "@/modules/leads/query";
import { conditionalLabel, isLineConditional, isQuoteConditional } from "./conditional";
import { accraToday, validateRange } from "./dates";
import { checkLineAmounts, quoteTotals, toDb, toMoney } from "./pricing";
import * as repo from "./repo";
import { generateQuoteReference, revisionReference } from "./service-pure";
import { amendQuoteSchema, closeQuoteSchema, createQuoteSchema, linkQuoteSchema, listQuotesSchema, quoteZodFields, sendQuoteSchema, updateQuoteSchema, type LineInput } from "./schema";
import { canAmend, canTransition, isEditable, QUOTE_TRANSITIONS } from "./state-machine";
import { DEFAULT_HOLD_HOURS, type LineDto, type QuoteDetail, type QuoteStatus, type QuoteSummary } from "./types";

/**
 * Quotes (Release B4). Every method takes an explicit staff context and re-checks an active, verified ADMIN
 * inside the transaction. Writes use expectedVersion (optimistic) and a row lock, and write a PII-free audit
 * event in the same transaction: ids, codes, counts and amounts only, never names, contacts, notes or reasons.
 * Prices are entered by the founder per quote. Nothing here defaults a price or calculates tax.
 */

type Ctx = Pick<StaffContext, "userId">;
export type QuoteDeps = { now?: Date; sleep?: (ms: number) => Promise<void> };

const SWEEP_ATTEMPTS = 4;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const STALE = "This quote changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = () => new AdminError("NOT_FOUND", "Quote not found.");
const SWEEP_BATCH = 50;

function isUniqueViolation(error: unknown, constraint: string): boolean {
  const e = error as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return (e?.code ?? e?.cause?.code) === "23505" && (e?.constraint ?? e?.cause?.constraint) === constraint;
}

// ---------------------------------------------------------------- line building

type BuiltLine = {
  row: Omit<repo.NewLine, "quoteId">;
  amount: bigint;
  tax: bigint;
  conditional: boolean;
};

/** Validates every line, prices it from the entered amounts only, snapshots the placement and decides conditional. */
async function buildLines(tx: DbExecutor, inputs: readonly LineInput[], now: Date): Promise<BuiltLine[]> {
  const fields: Record<string, string> = {};
  const ids = [...new Set(inputs.flatMap((l) => (l.placementId ? [l.placementId] : [])))];
  const info = await repo.placementInfo(tx, ids);
  const built: BuiltLine[] = [];
  for (const [i, l] of inputs.entries()) {
    const key = (f: string) => `lines.${i}.${f}`;
    const range = validateRange(l.startDate, l.endDate);
    if (!range.ok) fields[key("endDate")] ??= range.reason;
    const p = l.placementId ? info.get(l.placementId) : undefined;
    if (l.placementId && !p) fields[key("placementId")] = "Placement not found";
    if (p && p.format !== l.format) fields[key("format")] = `This placement is a ${p.format.toLowerCase()}`;
    if (l.format === "WALL" && l.quantity !== 1) fields[key("quantity")] = "A wall line has quantity 1";
    const check = checkLineAmounts(l, l.amountPesewas);
    if (!check.ok) fields[key(check.field)] = check.message;
    if (!range.ok || !check.ok || (l.placementId && !p)) continue;
    const eligible = l.placementId ? await isPlacementEligibleForCommitments(tx, l.placementId, now) : false;
    const conditional = isLineConditional({ placementId: l.placementId ?? null, eligible });
    built.push({
      amount: check.amount,
      tax: l.taxPesewas,
      conditional,
      row: {
        placementId: l.placementId ?? null,
        format: l.format,
        startDate: l.startDate,
        endDate: l.endDate,
        quantity: l.quantity,
        unitRatePesewas: toDb(l.unitRatePesewas),
        mediaPesewas: toDb(l.mediaPesewas),
        productionPesewas: toDb(l.productionPesewas),
        discountPesewas: toDb(l.discountPesewas),
        taxPesewas: toDb(l.taxPesewas),
        amountPesewas: toDb(check.amount),
        allocationRationale: l.allocationRationale || null,
        scopeSnapshot: snapshot(i, l, p, conditional),
      },
    });
  }
  if (Object.keys(fields).length) throw invalid(fields);
  return built;
}

function snapshot(position: number, l: LineInput, p: repo.PlacementInfo | undefined, conditional: boolean) {
  return {
    position,
    conditional,
    prospect: !p,
    placement: p ? { slug: p.slug, title: p.title, format: p.format, capacity: p.capacity } : null,
    site: p ? { title: p.siteTitle, area: p.area, city: p.city } : null,
    taxLabel: l.taxLabel || null,
    scopeNote: l.scopeNote || null,
  };
}

const totalsOf = (built: BuiltLine[]) => quoteTotals(built.map((b) => ({ amountPesewas: b.amount, taxPesewas: b.tax })));
const totalsRow = (t: ReturnType<typeof totalsOf>) => ({ subtotalPesewas: toDb(t.subtotalPesewas), taxPesewas: toDb(t.taxPesewas), totalPesewas: toDb(t.totalPesewas) });

// ---------------------------------------------------------------- views

function toSummary(q: repo.QuoteRow): Omit<QuoteSummary, "lineCount" | "organizationName"> {
  return {
    id: q.id,
    reference: q.reference,
    status: q.status,
    revision: q.revision,
    organizationId: q.organizationId,
    leadId: q.leadId,
    conditional: q.conditional,
    conditionalLabel: conditionalLabel(q.conditional),
    validUntil: q.validUntil,
    currency: q.currency,
    subtotalPesewas: toMoney(q.subtotalPesewas),
    taxPesewas: toMoney(q.taxPesewas),
    totalPesewas: toMoney(q.totalPesewas),
    holdDurationHours: q.holdDurationHours,
    version: q.version,
    updatedAt: q.updatedAt,
  };
}

function toLineDto(l: repo.LineRow): LineDto {
  const snap = (l.scopeSnapshot ?? {}) as { conditional?: boolean; taxLabel?: string | null };
  return {
    id: l.id,
    placementId: l.placementId,
    format: l.format,
    startDate: l.startDate,
    endDate: l.endDate,
    quantity: l.quantity,
    unitRatePesewas: toMoney(l.unitRatePesewas),
    mediaPesewas: toMoney(l.mediaPesewas),
    productionPesewas: toMoney(l.productionPesewas),
    discountPesewas: toMoney(l.discountPesewas),
    taxPesewas: toMoney(l.taxPesewas),
    amountPesewas: toMoney(l.amountPesewas),
    currency: l.currency,
    taxLabel: snap.taxLabel ?? null,
    scopeSnapshot: l.scopeSnapshot,
    allocationRationale: l.allocationRationale,
    conditional: l.placementId === null || snap.conditional !== false,
  };
}

export async function quoteDetail(executor: DbExecutor, id: string): Promise<QuoteDetail> {
  const q = await repo.findQuote(executor, id);
  if (!q) throw notFound();
  const [org, lines, holds, events, next] = await Promise.all([
    repo.findOrganization(executor, q.organizationId),
    repo.linesOf(executor, id),
    repo.heldRows(executor, id),
    repo.timeline(executor, id),
    repo.successorOf(executor, id),
  ]);
  return {
    quote: {
      ...toSummary(q),
      supersedesQuoteId: q.supersedesQuoteId,
      supersededByQuoteId: next?.id ?? null,
      sentAt: q.sentAt,
      closedAt: q.closedAt,
      closedReason: q.closedReason,
      acceptedAt: q.acceptedAt,
      acceptedBy: q.acceptedBy,
      termsVersion: q.termsVersion,
      contractRef: q.contractRef,
      acceptanceReceivedAt: q.acceptanceReceivedAt,
      acceptanceNote: q.acceptanceNote,
      createdBy: q.createdBy,
      createdAt: q.createdAt,
    },
    organization: { id: q.organizationId, displayName: org?.displayName ?? "" },
    lines: lines.map(toLineDto),
    holds: holds.flatMap((h) => (h.lineId && h.holdExpiresAt ? [{ lineId: h.lineId, unitKey: h.unitKey, startDate: h.startDate, endDate: h.endDate, holdExpiresAt: h.holdExpiresAt }] : [])),
    timeline: events,
    allowedTransitions: [...QUOTE_TRANSITIONS[q.status]],
  };
}

// ---------------------------------------------------------------- expiry

/**
 * Moves SENT quotes whose validity has passed to EXPIRED and releases their holds. Bounded, and rows are locked
 * with SKIP LOCKED so concurrent sweeps never wait on each other. Never uses NOW() in a constraint: `now` is explicit.
 * Internal (no staff context): callers authorize first, or it runs from the secured cron route.
 */
export async function expireDueQuotes(db: Database, now: Date, limit = SWEEP_BATCH, requestId?: string, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<{ expired: number; releasedHolds: number; expiredHolds: number }> {
  // Bounded retry on deadlock or serialization failure, like hold and confirm, so a lost lock race never fails a request.
  for (let attempt = 1; ; attempt++) {
    try {
      return await sweepOnce(db, now, limit, requestId);
    } catch (error) {
      if (!isRetryableTransactionError(error) || attempt >= SWEEP_ATTEMPTS) throw error;
      await sleep(10 * attempt + Math.floor(Math.random() * 15));
    }
  }
}

/**
 * Lock order, the same as hold: quote, then units (placement, unit key, id), then reservation rows. All due quotes are locked
 * and all their units are locked before any reservation row is written, so the sweep never holds a row while waiting for a unit.
 */
async function sweepOnce(db: Database, now: Date, limit: number, requestId?: string): Promise<{ expired: number; releasedHolds: number; expiredHolds: number }> {
  return db.transaction(async (tx) => {
    const ids = await repo.dueSentQuoteIds(tx, now, Math.max(1, Math.min(limit, 500)));
    const live: Array<{ id: string; version: number; revision: number }> = [];
    for (const id of ids) {
      const q = await repo.lockQuote(tx, id);
      if (q && q.status === "SENT") live.push({ id, version: q.version, revision: q.revision });
    }
    await lockUnitsOfQuotes(tx, live.map((l) => l.id));
    let released = 0;
    for (const q of live) {
      const row = await repo.updateQuoteRow(tx, q.id, q.version, { status: "EXPIRED", closedAt: now });
      if (!row) continue;
      const n = await repo.releaseHeldRows(tx, q.id);
      released += n;
      await recordAuditEvent(tx, { actorType: "SYSTEM", entityType: "quote", entityId: q.id, action: "QUOTE_EXPIRED", metadata: { releasedHolds: n, revision: q.revision }, requestId });
    }
    // Opportunistic expiry of lapsed holds that belong to quotes still SENT (their rows are explicitly moved to EXPIRED).
    const expiredHolds = await expireDueHeld(tx, now, Math.max(1, Math.min(limit * 4, 500)));
    return { expired: ids.length, releasedHolds: released, expiredHolds };
  });
}

// ---------------------------------------------------------------- reads

export async function listQuotes(db: Database, ctx: Ctx, query: unknown, deps: QuoteDeps = {}) {
  const parsed = listQuotesSchema.safeParse(query ?? {});
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  await expireDueQuotes(db, deps.now ?? new Date(), undefined, undefined, deps.sleep);
  const rows = await repo.listQuoteRows(db, parsed.data);
  return rows.map((r): QuoteSummary => ({ ...toSummary(r.quote), organizationName: r.organizationName, lineCount: r.lineCount }));
}

export async function getQuote(db: Database, ctx: Ctx, id: string, deps: QuoteDeps = {}): Promise<QuoteDetail> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  await expireDueQuotes(db, deps.now ?? new Date(), undefined, undefined, deps.sleep);
  return quoteDetail(db, id);
}

// ---------------------------------------------------------------- create and edit

type CreateQuoteData = z.infer<typeof createQuoteSchema>;

/**
 * Inserts a DRAFT quote and its lines inside the caller's transaction and writes the QUOTE_CREATED audit event. The caller has already authorized
 * the staff user. `auditExtra` adds PII-free ids (for example the previous booking of a renewal). Collisions of the random reference raise 23505.
 */
export async function createQuoteInTx(tx: DbExecutor, ctx: Ctx, d: CreateQuoteData, now: Date, requestId?: string, auditExtra: Record<string, string | boolean> = {}): Promise<string> {
  const org = await repo.findOrganization(tx, d.organizationId);
  if (!org || org.lifecycle !== "ACTIVE") throw invalid({ organizationId: "Choose an existing active organization" });
  if (d.leadId && !(await repo.leadExists(tx, d.leadId))) throw invalid({ leadId: "Lead not found" });
  const built = await buildLines(tx, d.lines ?? [], now);
  const conditional = isQuoteConditional(built.map((b) => ({ placementId: b.row.placementId ?? null, eligible: !b.conditional })));
  const totals = totalsOf(built);
  const created = await repo.insertQuote(tx, {
    organizationId: d.organizationId,
    leadId: d.leadId ?? null,
    reference: generateQuoteReference(),
    validUntil: d.validUntil ? new Date(d.validUntil) : null,
    holdDurationHours: d.holdDurationHours ?? DEFAULT_HOLD_HOURS,
    conditional,
    ...totalsRow(totals),
    createdBy: ctx.userId,
  });
  await repo.insertLines(tx, built.map((b) => ({ ...b.row, quoteId: created.id })));
  await recordAuditEvent(tx, {
    actorType: "USER",
    actorId: ctx.userId,
    entityType: "quote",
    entityId: created.id,
    action: "QUOTE_CREATED",
    metadata: { organizationId: d.organizationId, ...(d.leadId ? { leadId: d.leadId } : {}), lines: built.length, conditional, totalPesewas: Number(totals.totalPesewas), revision: 1, ...auditExtra },
    requestId,
  });
  return created.id;
}

export async function createQuote(db: Database, ctx: Ctx, input: unknown, requestId?: string, deps: QuoteDeps = {}): Promise<QuoteDetail> {
  const parsed = createQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  for (let attempt = 0; ; attempt++) {
    try {
      const id = await db.transaction(async (tx) => {
        await assertActiveAdmin(tx, ctx);
        return createQuoteInTx(tx, ctx, d, now, requestId);
      });
      return await quoteDetail(db, id);
    } catch (error) {
      if (attempt < 3 && isUniqueViolation(error, "quote_reference_key")) continue;
      throw error;
    }
  }
}

/** Edits a DRAFT: validity, hold duration and the full line set (replaced as a whole). Sent quotes are amended instead. */
export async function updateQuote(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: QuoteDeps = {}): Promise<QuoteDetail> {
  const parsed = updateQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await repo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (!isEditable(q.status)) throw new AdminError("INVALID_TRANSITION", "Only a draft quote can be edited. Create a new revision instead.");
    const patch: repo.QuotePatch = {};
    if (d.validUntil !== undefined) patch.validUntil = d.validUntil ? new Date(d.validUntil) : null;
    if (d.holdDurationHours !== undefined) patch.holdDurationHours = d.holdDurationHours;
    let lineCount = -1;
    if (d.lines !== undefined) {
      const built = await buildLines(tx, d.lines, now);
      await repo.deleteLines(tx, id);
      await repo.insertLines(tx, built.map((b) => ({ ...b.row, quoteId: id })));
      Object.assign(patch, totalsRow(totalsOf(built)), { conditional: isQuoteConditional(built.map((b) => ({ placementId: b.row.placementId ?? null, eligible: !b.conditional }))) });
      lineCount = built.length;
    }
    const row = await repo.updateQuoteRow(tx, id, q.version, patch);
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "quote",
      entityId: id,
      action: "QUOTE_UPDATED",
      metadata: { fields: Object.keys(d).filter((k) => k !== "expectedVersion").sort().join(","), version: row.version, conditional: row.conditional, totalPesewas: row.totalPesewas, ...(lineCount >= 0 ? { lines: lineCount } : {}) },
      requestId,
    });
  });
  return quoteDetail(db, id);
}

// ---------------------------------------------------------------- link (explicit, audited)

/**
 * Links a quote to a lead or re-points its organization. These are explicit staff actions: nothing is merged
 * by contact details. The organization can only change while the quote is a DRAFT; the lead link can change until acceptance.
 */
export async function linkQuote(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string): Promise<QuoteDetail> {
  const parsed = linkQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await repo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (q.status === "ACCEPTED") throw new AdminError("INVALID_TRANSITION", "An accepted quote cannot change.");
    const patch: repo.QuotePatch = {};
    const events: Array<{ action: string; metadata: Record<string, string | number | boolean> }> = [];
    if (d.leadId !== undefined && d.leadId !== q.leadId) {
      if (d.leadId !== null && !(await repo.leadExists(tx, d.leadId))) throw invalid({ leadId: "Lead not found" });
      patch.leadId = d.leadId;
      events.push(d.leadId === null ? { action: "QUOTE_LEAD_UNLINKED", metadata: { leadId: q.leadId ?? "" } } : { action: "QUOTE_LEAD_LINKED", metadata: { leadId: d.leadId, ...(q.leadId ? { previousLeadId: q.leadId } : {}) } });
    }
    if (d.organizationId !== undefined && d.organizationId !== q.organizationId) {
      if (!isEditable(q.status)) throw new AdminError("INVALID_TRANSITION", "The organization can only change while the quote is a draft.");
      const org = await repo.findOrganization(tx, d.organizationId);
      if (!org || org.lifecycle !== "ACTIVE") throw invalid({ organizationId: "Choose an existing active organization" });
      patch.organizationId = d.organizationId;
      events.push({ action: "QUOTE_ORGANIZATION_LINKED", metadata: { organizationId: d.organizationId, previousOrganizationId: q.organizationId } });
    }
    if (events.length === 0) return;
    const row = await repo.updateQuoteRow(tx, id, q.version, patch);
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    for (const e of events) {
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "quote", entityId: id, action: e.action, metadata: { ...e.metadata, version: row.version }, requestId });
    }
  });
  return quoteDetail(db, id);
}

// ---------------------------------------------------------------- send, close, amend

/**
 * DRAFT to SENT: stores the manual quote. No payment request is created and nothing is held here (holds are explicit).
 * Re-evaluates eligibility for every line, so a placement whose approval lapsed since drafting makes the quote conditional.
 */
export async function sendQuote(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: QuoteDeps = {}): Promise<QuoteDetail> {
  const parsed = sendQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const now = deps.now ?? new Date();
  await expireDueQuotes(db, now, undefined, undefined, deps.sleep);
  await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await repo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (!canTransition(q.status, "SENT")) throw new AdminError("INVALID_TRANSITION", `A ${q.status.toLowerCase()} quote cannot be sent.`);
    const lines = await repo.linesOf(tx, id);
    const fields: Record<string, string> = {};
    if (lines.length === 0) fields.lines = "Add at least one line before sending";
    if (!q.validUntil || q.validUntil.getTime() <= now.getTime()) fields.validUntil = "Enter a validity date and time in the future";
    const today = accraToday(now);
    for (const [i, l] of lines.entries()) if (l.endDate <= today) fields[`lines.${i}.endDate`] = "This line ends in the past";
    const org = await repo.findOrganization(tx, q.organizationId);
    if (!org || org.lifecycle !== "ACTIVE") fields.organizationId = "The organization is not active";
    if (Object.keys(fields).length) throw invalid(fields);

    const flags: Array<{ placementId: string | null; eligible: boolean }> = [];
    for (const l of lines) {
      const eligible = l.placementId ? await isPlacementEligibleForCommitments(tx, l.placementId, now) : false;
      flags.push({ placementId: l.placementId, eligible });
      const snap = (l.scopeSnapshot ?? {}) as Record<string, unknown>;
      const conditional = isLineConditional({ placementId: l.placementId, eligible });
      if (snap.conditional !== conditional) await repo.setLineSnapshot(tx, l.id, { ...snap, conditional });
    }
    const conditional = isQuoteConditional(flags);
    const row = await repo.updateQuoteRow(tx, id, q.version, { status: "SENT", sentAt: now, conditional });
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "quote",
      entityId: id,
      action: "QUOTE_SENT",
      metadata: { conditional, lines: lines.length, totalPesewas: row.totalPesewas, revision: row.revision, version: row.version },
      requestId,
    });
  });
  return quoteDetail(db, id);
}

/** DECLINED (from SENT) or WITHDRAWN (from DRAFT or SENT). Releases any holds. Never frees delivered dates (B4 has no live bookings). */
export async function closeQuote(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: QuoteDeps = {}): Promise<QuoteDetail> {
  const parsed = closeQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  await expireDueQuotes(db, now, undefined, undefined, deps.sleep);
  await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await repo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    await closeLocked(tx, q, d.status, d.reason, now, ctx, requestId);
  });
  return quoteDetail(db, id);
}

async function closeLocked(tx: DbExecutor, q: repo.QuoteRow, status: Extract<QuoteStatus, "DECLINED" | "WITHDRAWN">, reason: string, now: Date, ctx: Ctx, requestId?: string): Promise<void> {
  if (!canTransition(q.status, status)) throw new AdminError("INVALID_TRANSITION", `A ${q.status.toLowerCase()} quote cannot be ${status.toLowerCase()}.`);
  const row = await repo.updateQuoteRow(tx, q.id, q.version, { status, closedAt: now, closedReason: reason });
  if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
  const released = await repo.releaseHeldRows(tx, q.id);
  await recordAuditEvent(tx, {
    actorType: "USER",
    actorId: ctx.userId,
    entityType: "quote",
    entityId: q.id,
    action: status === "DECLINED" ? "QUOTE_DECLINED" : "QUOTE_WITHDRAWN",
    metadata: { fromStatus: q.status, toStatus: status, releasedHolds: released, revision: q.revision, version: row.version },
    requestId,
  });
}

/**
 * Creates the next revision as a new DRAFT (same organization and lead, copied lines and the founder's prices, validity
 * cleared so it must be re-entered). The old revision keeps its totals. A SENT revision is withdrawn in the same transaction,
 * which releases its holds. An ACCEPTED revision is left as it is.
 */
export async function amendQuote(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: QuoteDeps = {}): Promise<QuoteDetail> {
  const parsed = amendQuoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const now = deps.now ?? new Date();
  await expireDueQuotes(db, now, undefined, undefined, deps.sleep);
  const newId = await db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const q = await repo.lockQuote(tx, id);
    if (!q) throw notFound();
    if (q.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (!canAmend(q.status)) throw new AdminError("INVALID_TRANSITION", "A draft is edited directly. Only a sent, accepted or closed quote can be amended.");
    if (await repo.successorOf(tx, id)) throw new AdminError("INVALID_TRANSITION", "This quote already has a newer revision.");
    const org = await repo.findOrganization(tx, q.organizationId);
    if (!org || org.lifecycle !== "ACTIVE") throw invalid({ organizationId: "The organization is not active" });
    if (q.status === "SENT") await closeLocked(tx, q, "WITHDRAWN", "Replaced by a new revision", now, ctx, requestId);
    const lines = await repo.linesOf(tx, id);
    const revision = q.revision + 1;
    const created = await repo.insertQuote(tx, {
      organizationId: q.organizationId,
      leadId: q.leadId,
      reference: revisionReference(q.reference, revision),
      revision,
      supersedesQuoteId: q.id,
      validUntil: null,
      holdDurationHours: q.holdDurationHours,
      conditional: q.conditional,
      subtotalPesewas: q.subtotalPesewas,
      taxPesewas: q.taxPesewas,
      totalPesewas: q.totalPesewas,
      createdBy: ctx.userId,
    });
    await repo.insertLines(
      tx,
      lines.map((l) => ({
        quoteId: created.id,
        placementId: l.placementId,
        format: l.format,
        startDate: l.startDate,
        endDate: l.endDate,
        quantity: l.quantity,
        unitRatePesewas: l.unitRatePesewas,
        mediaPesewas: l.mediaPesewas,
        productionPesewas: l.productionPesewas,
        discountPesewas: l.discountPesewas,
        taxPesewas: l.taxPesewas,
        amountPesewas: l.amountPesewas,
        scopeSnapshot: l.scopeSnapshot,
        allocationRationale: l.allocationRationale,
      })),
    );
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "quote",
      entityId: created.id,
      action: "QUOTE_AMENDED",
      metadata: { supersedesQuoteId: q.id, fromStatus: q.status, revision, lines: lines.length, totalPesewas: q.totalPesewas },
      requestId,
    });
    return created.id;
  });
  return quoteDetail(db, newId);
}
