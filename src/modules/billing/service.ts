import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { paymentVerifyRequiresDifferentStaff } from "@/lib/env";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { toMoney } from "@/modules/quotes/pricing";
import { quoteZodFields } from "@/modules/quotes/schema";
import { findQuote, linesOf, type LineRow, type QuoteRow } from "@/modules/quotes/repo";
import { pgCode, pgConstraint } from "@/modules/reservations/pure";
import {
  evidenceFingerprint,
  generateInvoiceReference,
  invoiceSnapshots,
  normalizeProvider,
  normalizeReference,
  referenceFingerprint,
  refundHeadroom,
  toSummary,
} from "./pure";
import * as repo from "./repo";
import { recordAdjustmentSchema, recordPaymentSchema, rejectPaymentSchema, reissueInvoiceSchema, reversePaymentSchema, verifyPaymentSchema, voidInvoiceSchema } from "./schema";
import type { AdjustmentDto, InvoiceBilling, InvoiceDto, PaymentDto } from "./types";

/**
 * Billing (Release B5). There is no payment provider and no money movement: every payment here is a record of a transfer that happened
 * outside the system. A payment is REPORTED by an admin, VERIFIED by a separate command that needs the cleared-funds evidence and an explicit
 * confirmation (never from a screenshot), and can be REJECTED or, after verification, REVERSED. Refunds and credits are separate append-only
 * records. The payment status is derived from VERIFIED payments minus those adjustments and is never stored (see pure.derivePaymentStatus).
 *
 * Lock order: invoice row first, then payment rows. Every method re-authorizes in its own transaction and audits in it.
 * Audit rows carry ids, codes, amounts and a reference fingerprint (hash prefix and masked tail), never the reference, names or free text.
 */

type Ctx = Pick<StaffContext, "userId">;
export type BillingDeps = { now?: Date; requireDifferentVerifier?: boolean };

const STALE = "This record changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const invoiceNotFound = () => new AdminError("NOT_FOUND", "Invoice not found.");
const paymentNotFound = () => new AdminError("NOT_FOUND", "Payment not found.");
/** Reports dated slightly ahead (clock skew) are accepted. Anything further is a typo. */
const FUTURE_TOLERANCE_MS = 5 * 60_000;

// ---------------------------------------------------------------- views

export function toInvoiceDto(r: repo.InvoiceRow): InvoiceDto {
  return {
    id: r.id,
    bookingId: r.bookingId,
    reference: r.reference,
    state: r.state,
    currency: r.currency,
    subtotalPesewas: toMoney(r.subtotalPesewas),
    taxPesewas: toMoney(r.taxPesewas),
    totalPesewas: toMoney(r.totalPesewas),
    termsSnapshot: r.termsSnapshot,
    taxSnapshot: r.taxSnapshot,
    issuedAt: r.issuedAt,
    issuedBy: r.issuedBy,
    voidedAt: r.voidedAt,
    voidReason: r.voidReason,
    version: r.version,
  };
}

const adjustmentDto = (a: repo.AdjustmentRow): AdjustmentDto => ({
  id: a.id,
  invoiceId: a.invoiceId,
  paymentRecordId: a.paymentRecordId,
  kind: a.kind,
  amountPesewas: toMoney(a.amountPesewas),
  currency: a.currency,
  reason: a.reason,
  externalRef: a.externalRef,
  recordedBy: a.recordedBy,
  createdAt: a.createdAt,
});

function paymentDto(p: repo.PaymentRow, adjusted: bigint): PaymentDto {
  return {
    id: p.id,
    invoiceId: p.invoiceId,
    method: p.method,
    provider: p.provider,
    reference: p.reference,
    amountPesewas: toMoney(p.amountPesewas),
    currency: p.currency,
    reportedAt: p.reportedAt,
    verifiedBy: p.verifiedBy,
    verifiedAt: p.verifiedAt,
    clearanceRef: p.clearanceRef,
    reversedAt: p.reversedAt,
    decisionReason: p.decisionReason,
    state: p.state,
    version: p.version,
    adjustedPesewas: adjusted.toString(),
  };
}

/** Invoice, payments, adjustments and the derived payment summary. No authorization: callers authorize. */
export async function invoiceBilling(executor: DbExecutor, invoiceRow: repo.InvoiceRow): Promise<InvoiceBilling> {
  const [payments, adjustments, sums] = await Promise.all([repo.paymentsOf(executor, invoiceRow.id), repo.adjustmentsOf(executor, invoiceRow.id), repo.sumsOf(executor, [invoiceRow.id])]);
  const s = sums.get(invoiceRow.id)!;
  const perPayment = new Map<string, bigint>();
  for (const a of adjustments) perPayment.set(a.paymentRecordId, (perPayment.get(a.paymentRecordId) ?? 0n) + BigInt(a.amountPesewas));
  return {
    invoice: toInvoiceDto(invoiceRow),
    payments: payments.map((p) => paymentDto(p, perPayment.get(p.id) ?? 0n)),
    adjustments: adjustments.map(adjustmentDto),
    summary: toSummary({ totalPesewas: BigInt(invoiceRow.totalPesewas), verifiedPesewas: s.verified, adjustedPesewas: s.adjusted, awaitingVerification: s.awaiting }),
  };
}

/** Staff read of one invoice with its payments, adjustments and derived status. */
export async function getInvoiceBilling(db: Database, ctx: Ctx, invoiceId: string): Promise<InvoiceBilling> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(invoiceId)) throw invoiceNotFound();
  const row = await repo.findInvoice(db, invoiceId);
  if (!row) throw invoiceNotFound();
  return invoiceBilling(db, row);
}

/** The derived payment status of an invoice, from the database. The only place a status is produced. */
export async function derivedPaymentSummary(executor: DbExecutor, invoiceId: string) {
  const row = await repo.findInvoice(executor, invoiceId);
  if (!row) throw invoiceNotFound();
  return (await invoiceBilling(executor, row)).summary;
}

// ---------------------------------------------------------------- invoice at confirm

/**
 * Creates the invoice of a booking inside the caller's transaction (the B4 confirm transaction, or a reissue). Totals, currency and terms
 * come from the accepted quote and are never recalculated; the database also checks they equal the quote (invoice_totals_match_quote).
 * Collisions of the random reference raise 23505 on invoice_reference_key and the caller's transaction retries with a new one.
 */
export async function issueInvoiceInTx(tx: DbExecutor, input: { ctx: Ctx; bookingId: string; quote: QuoteRow; lines: LineRow[]; now: Date; requestId?: string; action?: string; reason?: string }): Promise<repo.InvoiceRow> {
  const { quote: q } = input;
  const snaps = invoiceSnapshots(
    { reference: q.reference, revision: q.revision, termsVersion: q.termsVersion, contractRef: q.contractRef, acceptedAt: q.acceptedAt, acceptanceReceivedAt: q.acceptanceReceivedAt, currency: q.currency, subtotalPesewas: q.subtotalPesewas, taxPesewas: q.taxPesewas, totalPesewas: q.totalPesewas },
    input.lines,
  );
  const row = await repo.insertInvoice(tx, {
    bookingId: input.bookingId,
    reference: generateInvoiceReference(),
    termsSnapshot: input.reason ? { ...snaps.termsSnapshot, reissueReason: input.reason } : snaps.termsSnapshot,
    taxSnapshot: snaps.taxSnapshot,
    subtotalPesewas: q.subtotalPesewas,
    taxPesewas: q.taxPesewas,
    totalPesewas: q.totalPesewas,
    currency: q.currency,
    state: "ISSUED",
    issuedAt: input.now,
    issuedBy: input.ctx.userId,
  });
  await recordAuditEvent(tx, {
    actorType: "USER",
    actorId: input.ctx.userId,
    entityType: "invoice",
    entityId: row.id,
    action: input.action ?? "INVOICE_ISSUED",
    metadata: { bookingId: input.bookingId, totalPesewas: String(row.totalPesewas), taxPesewas: String(row.taxPesewas), currency: row.currency, ...(input.reason ? { reasonGiven: true } : {}) },
    requestId: input.requestId,
  });
  return row;
}

// ---------------------------------------------------------------- record

/** Admin reports a payment made outside the system. It stays REPORTED and never counts until verified. */
export async function recordPayment(db: Database, ctx: Ctx, invoiceId: string, input: unknown, requestId?: string, deps: BillingDeps = {}): Promise<InvoiceBilling> {
  const parsed = recordPaymentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(invoiceId)) throw invoiceNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  const reportedAt = new Date(d.reportedAt);
  const provider = normalizeProvider(d.provider);
  const normalized = normalizeReference(d.reference);
  if (!provider) throw invalid({ provider: "Enter the bank or mobile money network" });
  if (!normalized) throw invalid({ reference: "Enter the payment reference" });
  if (reportedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw invalid({ reportedAt: "The payment cannot be reported in the future" });
  try {
    return await db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const inv = await repo.lockInvoice(tx, invoiceId);
      if (!inv) throw invoiceNotFound();
      if (inv.state !== "ISSUED") throw new AdminError("INVALID_TRANSITION", "This invoice is void. Payments cannot be recorded against it.");
      if (d.currency.toUpperCase() !== inv.currency) throw invalid({ currency: `The payment currency must equal the invoice currency (${inv.currency})` });
      const bk = await repo.bookingState(tx, inv.bookingId);
      if (!bk || bk.status === "CANCELLED") throw new AdminError("INVALID_TRANSITION", "This booking is cancelled. Payments cannot be recorded against its invoice.");
      const row = await repo.insertPayment(tx, {
        invoiceId,
        method: d.method,
        provider,
        reference: d.reference,
        normalizedReference: normalized,
        amountPesewas: Number(d.amountPesewas),
        currency: inv.currency,
        reportedAt,
        reportedBy: ctx.userId,
        state: "REPORTED",
      });
      const fp = referenceFingerprint(normalized);
      await recordAuditEvent(tx, {
        actorType: "USER",
        actorId: ctx.userId,
        entityType: "payment",
        entityId: row.id,
        action: "PAYMENT_REPORTED",
        metadata: { invoiceId, bookingId: inv.bookingId, method: d.method, amountPesewas: d.amountPesewas.toString(), currency: inv.currency, referenceHash: fp.hash, referenceTail: fp.tail },
        requestId,
      });
      return invoiceBilling(tx, inv);
    });
  } catch (error) {
    if (pgCode(error) === "23505" && pgConstraint(error) === "payment_record_reference_key") {
      throw new AdminError("DUPLICATE_PAYMENT", "A payment with this method, provider and reference was already recorded.", { reference: "Already recorded for this method and provider" });
    }
    throw error;
  }
}

// ---------------------------------------------------------------- decisions

type Decision = "verify" | "reject" | "reverse";

/** Shared locking and guards for the three decisions: invoice lock, payment lock, version, state. Each decision has its own command and audit. */
async function lockForDecision(tx: DbExecutor, paymentId: string, expectedVersion: number, from: "REPORTED" | "VERIFIED", decision: Decision) {
  const probe = await repo.findPayment(tx, paymentId);
  if (!probe) throw paymentNotFound();
  const inv = await repo.lockInvoice(tx, probe.invoiceId);
  if (!inv) throw paymentNotFound();
  const pay = await repo.lockPayment(tx, paymentId);
  if (!pay) throw paymentNotFound();
  if (pay.version !== expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
  if (pay.state !== from) {
    const verb = decision === "reverse" ? "Only a verified payment can be reversed" : decision === "verify" ? "Only a reported payment can be verified" : "Only a reported payment can be rejected";
    throw new AdminError("INVALID_TRANSITION", `${verb}. This payment is ${pay.state.toLowerCase()}.`);
  }
  return { inv, pay };
}

/**
 * ADMIN verifies a reported payment: the funds were seen as cleared. Needs the evidence reference text and the explicit confirmation flag.
 * A different code path from recordPayment, so a report can never verify itself.
 */
export async function verifyPayment(db: Database, ctx: Ctx, paymentId: string, input: unknown, requestId?: string, deps: BillingDeps = {}): Promise<InvoiceBilling> {
  const parsed = verifyPaymentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(paymentId)) throw paymentNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const { inv, pay } = await lockForDecision(tx, paymentId, d.expectedVersion, "REPORTED", "verify");
    if (inv.state !== "ISSUED") throw new AdminError("INVALID_TRANSITION", "This invoice is void. Reject the payment instead.");
    if (pay.reportedBy === ctx.userId && (deps.requireDifferentVerifier ?? paymentVerifyRequiresDifferentStaff())) {
      throw new AdminError("FORBIDDEN", "A different staff member must verify a payment you reported.");
    }
    const bk = await repo.bookingState(tx, inv.bookingId);
    if (!bk || bk.status === "CANCELLED") throw new AdminError("INVALID_TRANSITION", "This booking is cancelled. Reject the payment instead; funds cannot be verified against a cancelled booking.");
    const row = await repo.updatePaymentRow(tx, paymentId, d.expectedVersion, { state: "VERIFIED", verifiedBy: ctx.userId, verifiedAt: now, clearanceRef: d.clearanceRef });
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "payment",
      entityId: paymentId,
      action: "PAYMENT_VERIFIED",
      metadata: { invoiceId: inv.id, bookingId: inv.bookingId, method: pay.method, amountPesewas: String(pay.amountPesewas), evidenceHash: evidenceFingerprint(d.clearanceRef), version: row.version },
      requestId,
    });
    return invoiceBilling(tx, inv);
  });
}

/** REPORTED to REJECTED with a reason. The reference becomes free for a corrected report. */
export async function rejectPayment(db: Database, ctx: Ctx, paymentId: string, input: unknown, requestId?: string): Promise<InvoiceBilling> {
  const parsed = rejectPaymentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(paymentId)) throw paymentNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const { inv, pay } = await lockForDecision(tx, paymentId, d.expectedVersion, "REPORTED", "reject");
    const row = await repo.updatePaymentRow(tx, paymentId, d.expectedVersion, { state: "REJECTED", decisionReason: d.reason });
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "payment",
      entityId: paymentId,
      action: "PAYMENT_REJECTED",
      metadata: { invoiceId: inv.id, bookingId: inv.bookingId, method: pay.method, amountPesewas: String(pay.amountPesewas), reasonGiven: true, version: row.version },
      requestId,
    });
    return invoiceBilling(tx, inv);
  });
}

/** VERIFIED to REVERSED with a reason. Refused when a refund or credit already points at the payment. Never deletes anything. */
export async function reversePayment(db: Database, ctx: Ctx, paymentId: string, input: unknown, requestId?: string, deps: BillingDeps = {}): Promise<InvoiceBilling> {
  const parsed = reversePaymentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(paymentId)) throw paymentNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const { inv, pay } = await lockForDecision(tx, paymentId, d.expectedVersion, "VERIFIED", "reverse");
    const adjustments = await repo.adjustmentsOf(tx, inv.id);
    if (adjustments.some((a) => a.paymentRecordId === paymentId)) throw new AdminError("INVALID_TRANSITION", "This payment has a refund or credit recorded against it and cannot be reversed.");
    const row = await repo.updatePaymentRow(tx, paymentId, d.expectedVersion, { state: "REVERSED", decisionReason: d.reason, reversedBy: ctx.userId, reversedAt: now });
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "payment",
      entityId: paymentId,
      action: "PAYMENT_REVERSED",
      metadata: { invoiceId: inv.id, bookingId: inv.bookingId, method: pay.method, amountPesewas: String(pay.amountPesewas), reasonGiven: true, version: row.version },
      requestId,
    });
    return invoiceBilling(tx, inv);
  });
}

// ---------------------------------------------------------------- refunds and credits

/**
 * Records a refund or credit against a VERIFIED payment. A distinct append-only record with an authorized reason; the payment row is never
 * edited and no money moves here. The total adjusted can never exceed what was verified, per payment and per invoice.
 */
export async function recordAdjustment(db: Database, ctx: Ctx, invoiceId: string, input: unknown, requestId?: string): Promise<InvoiceBilling> {
  const parsed = recordAdjustmentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(invoiceId)) throw invoiceNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const inv = await repo.lockInvoice(tx, invoiceId);
    if (!inv) throw invoiceNotFound();
    const pay = await repo.lockPayment(tx, d.paymentId);
    if (!pay || pay.invoiceId !== inv.id) throw invalid({ paymentId: "Choose a payment of this invoice" });
    if (pay.version !== d.expectedPaymentVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (pay.state !== "VERIFIED") throw new AdminError("INVALID_TRANSITION", `Only a verified payment can be refunded or credited. This payment is ${pay.state.toLowerCase()}.`);
    const adjustments = await repo.adjustmentsOf(tx, inv.id);
    const sums = (await repo.sumsOf(tx, [inv.id])).get(inv.id)!;
    const onPayment = adjustments.filter((a) => a.paymentRecordId === pay.id).reduce((n, a) => n + BigInt(a.amountPesewas), 0n);
    const room = refundHeadroom({ paymentPesewas: BigInt(pay.amountPesewas), adjustedOnPayment: onPayment, verifiedPesewas: sums.verified, adjustedPesewas: sums.adjusted });
    if (d.amountPesewas > room) {
      throw new AdminError("REFUND_EXCEEDS_NET", "A refund or credit cannot exceed the verified net of the payment.", { amountPesewas: `At most ${room.toString()} pesewas can still be refunded or credited` });
    }
    const row = await repo.insertAdjustment(tx, {
      invoiceId: inv.id,
      paymentRecordId: pay.id,
      kind: d.kind,
      amountPesewas: Number(d.amountPesewas),
      currency: inv.currency,
      reason: d.reason,
      externalRef: d.externalRef || null,
      recordedBy: ctx.userId,
    });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "payment_adjustment",
      entityId: row.id,
      action: d.kind === "REFUND" ? "PAYMENT_REFUND_RECORDED" : "PAYMENT_CREDIT_RECORDED",
      metadata: { invoiceId: inv.id, bookingId: inv.bookingId, paymentId: pay.id, kind: d.kind, amountPesewas: d.amountPesewas.toString(), reasonGiven: true },
      requestId,
    });
    return invoiceBilling(tx, inv);
  });
}

// ---------------------------------------------------------------- void and reissue

/**
 * Voids an invoice (corrections are VOID plus reissue, never an overwrite). Needs a reason and an invoice with no REPORTED or VERIFIED
 * payment left (reject or reverse them first), and a booking that is not yet scheduled or live.
 */
export async function voidInvoice(db: Database, ctx: Ctx, invoiceId: string, input: unknown, requestId?: string, deps: BillingDeps = {}): Promise<InvoiceBilling> {
  const parsed = voidInvoiceSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(invoiceId)) throw invoiceNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const inv = await repo.lockInvoice(tx, invoiceId);
    if (!inv) throw invoiceNotFound();
    if (inv.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (inv.state !== "ISSUED") throw new AdminError("INVALID_TRANSITION", "This invoice is already void.");
    const bk = await repo.bookingState(tx, inv.bookingId);
    if (bk && (bk.status === "SCHEDULED" || bk.status === "LIVE" || bk.status === "COMPLETED")) throw new AdminError("INVALID_TRANSITION", `The booking is ${bk.status.toLowerCase()}. Its invoice cannot be voided.`);
    const payments = await repo.paymentsOf(tx, inv.id);
    const live = payments.filter((p) => p.state === "REPORTED" || p.state === "VERIFIED");
    if (live.length > 0) {
      throw new AdminError("INVALID_TRANSITION", "This invoice has reported or verified payments. Reject or reverse them before voiding.", { payments: `${live.length} payment(s) still reported or verified` });
    }
    const row = await repo.updateInvoiceRow(tx, invoiceId, d.expectedVersion, { state: "VOID", voidedAt: now, voidReason: d.reason });
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "invoice",
      entityId: invoiceId,
      action: "INVOICE_VOIDED",
      metadata: { bookingId: inv.bookingId, totalPesewas: String(inv.totalPesewas), reasonGiven: true, version: row.version },
      requestId,
    });
    return invoiceBilling(tx, row);
  });
}

/**
 * Issues a replacement after a VOID: a new row from the same accepted quote snapshot (amounts are never recalculated). Only when the
 * booking has no ISSUED invoice and is not cancelled. The partial unique index also stops two concurrent reissues.
 */
export async function reissueInvoice(db: Database, ctx: Ctx, bookingId: string, input: unknown, requestId?: string, deps: BillingDeps = {}): Promise<InvoiceBilling> {
  const parsed = reissueInvoiceSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(bookingId)) throw new AdminError("NOT_FOUND", "Booking not found.");
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const now = deps.now ?? new Date();
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        await assertActiveAdmin(tx, ctx);
        const bk = await repo.lockBooking(tx, bookingId);
        if (!bk) throw new AdminError("NOT_FOUND", "Booking not found.");
        if (bk.status === "CANCELLED") throw new AdminError("INVALID_TRANSITION", "This booking is cancelled. An invoice cannot be reissued.");
        const existing = await repo.invoicesOfBooking(tx, bookingId);
        if (existing.some((i) => i.state === "ISSUED")) throw new AdminError("INVALID_TRANSITION", "This booking already has an issued invoice. Void it first to reissue.");
        const q = await findQuote(tx, bk.quoteId);
        if (!q) throw new AdminError("NOT_FOUND", "Quote not found.");
        const row = await issueInvoiceInTx(tx, { ctx, bookingId, quote: q, lines: await linesOf(tx, q.id), now, requestId, action: "INVOICE_REISSUED", reason: parsed.data.reason });
        return invoiceBilling(tx, row);
      });
    } catch (error) {
      if (pgCode(error) === "23505" && pgConstraint(error) === "invoice_reference_key" && attempt < 4) continue;
      throw error;
    }
  }
}
