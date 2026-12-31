import { createHash, randomInt } from "node:crypto";
import type { PaymentStatus, PaymentSummary } from "./types";

/** Pure billing helpers. Integer pesewas as bigint, no database, no clock. */

/**
 * Canonical form of an external payment reference: Unicode NFKC, all whitespace removed, upper-cased.
 * Two reports of the same bank or mobile money reference therefore collide however the payer spaced or cased it.
 * The result always satisfies the database check `normalized = upper(btrim(normalized))`.
 */
export function normalizeReference(raw: string): string {
  return raw.normalize("NFKC").replace(/\s+/gu, "").toUpperCase();
}

/** Provider names compare case-insensitively with single spaces; the unique index also applies upper(btrim()). */
export function normalizeProvider(raw: string): string {
  return raw.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/**
 * Audit-safe fingerprint of a payment reference: a 12 character SHA-256 prefix of the normalised reference and the
 * last 4 characters masked. The reference text itself never reaches an audit row or log.
 */
export function referenceFingerprint(normalized: string): { hash: string; tail: string } {
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  const tail = normalized.length > 4 ? `***${normalized.slice(-4)}` : "***";
  return { hash, tail };
}

export const evidenceFingerprint = (text: string): string => createHash("sha256").update(text.trim()).digest("hex").slice(0, 12);

export type StatusInput = { totalPesewas: bigint; verifiedPesewas: bigint; adjustedPesewas: bigint; awaitingVerification?: number };

/**
 * Payment status from VERIFIED payments minus refunds and credits. Reported, rejected and reversed payments never reach this
 * function: the caller sums VERIFIED rows only.
 *  - UNPAID: nothing is held net.
 *  - PARTIAL: net is above 0 and below the total.
 *  - PAID: net covers the total. `overpaid` flags a surplus.
 *  - REFUNDED: money was verified and every peso has been refunded or credited back.
 * A zero total invoice owes nothing and is PAID.
 */
export function derivePaymentStatus(input: StatusInput): { status: PaymentStatus; net: bigint; outstanding: bigint; overpaid: boolean; overpaidBy: bigint } {
  const { totalPesewas: total, verifiedPesewas: verified, adjustedPesewas: adjusted } = input;
  if (total < 0n || verified < 0n || adjusted < 0n) throw new RangeError("amounts cannot be negative");
  if (adjusted > verified) throw new RangeError("adjustments cannot exceed verified payments");
  const net = verified - adjusted;
  const outstanding = net >= total ? 0n : total - net;
  const overpaidBy = net > total ? net - total : 0n;
  let status: PaymentStatus;
  if (adjusted > 0n && net === 0n) status = "REFUNDED";
  else if (total === 0n) status = "PAID";
  else if (net === 0n) status = "UNPAID";
  else if (net < total) status = "PARTIAL";
  else status = "PAID";
  return { status, net, outstanding, overpaid: overpaidBy > 0n, overpaidBy };
}

export function toSummary(input: StatusInput): PaymentSummary {
  const d = derivePaymentStatus(input);
  return {
    status: d.status,
    totalPesewas: input.totalPesewas.toString(),
    verifiedPesewas: input.verifiedPesewas.toString(),
    adjustedPesewas: input.adjustedPesewas.toString(),
    netPesewas: d.net.toString(),
    outstandingPesewas: d.outstanding.toString(),
    overpaid: d.overpaid,
    overpaidByPesewas: d.overpaidBy.toString(),
    awaitingVerification: input.awaitingVerification ?? 0,
  };
}

/**
 * How much more can be refunded or credited against one verified payment, and against the invoice. Refunds can never exceed the
 * verified net: the lower of the two caps applies.
 */
export function refundHeadroom(input: { paymentPesewas: bigint; adjustedOnPayment: bigint; verifiedPesewas: bigint; adjustedPesewas: bigint }): bigint {
  const perPayment = input.paymentPesewas - input.adjustedOnPayment;
  const perInvoice = input.verifiedPesewas - input.adjustedPesewas;
  const room = perPayment < perInvoice ? perPayment : perInvoice;
  return room > 0n ? room : 0n;
}

/** Legal payment state moves (mirrors the database trigger keryx_payment_record_guard). */
export const PAYMENT_TRANSITIONS: Readonly<Record<string, readonly string[]>> = {
  REPORTED: ["VERIFIED", "REJECTED"],
  VERIFIED: ["REVERSED"],
  REJECTED: [],
  REVERSED: [],
};
export const canMovePayment = (from: string, to: string): boolean => PAYMENT_TRANSITIONS[from]?.includes(to) ?? false;

const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** INV- plus 8 random characters without look-alike glyphs. A unique index catches the rare collision and the transaction retries. */
export function generateInvoiceReference(): string {
  let id = "";
  for (let i = 0; i < 8; i++) id += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return `INV-${id}`;
}

export type QuoteForInvoice = {
  reference: string;
  revision: number;
  termsVersion: string | null;
  contractRef: string | null;
  acceptedAt: Date | null;
  acceptanceReceivedAt: Date | null;
  currency: string;
  subtotalPesewas: number;
  taxPesewas: number;
  totalPesewas: number;
};
export type LineForInvoice = { id: string; taxPesewas: number; scopeSnapshot: unknown };

/**
 * Snapshots for an invoice, taken from the accepted quote exactly as entered. Amounts are copied, never recalculated, and no tax rate or
 * tax name is invented: only the labels the founder typed on the quote lines appear. Wording and tax status stay subject to
 * the accountant's approval (docs/01, docs/06), which is stated in the snapshot.
 */
export function invoiceSnapshots(q: QuoteForInvoice, lines: readonly LineForInvoice[]): { termsSnapshot: Record<string, unknown>; taxSnapshot: Record<string, unknown> } {
  const labels = new Set<string>();
  const perLine = lines.map((l) => {
    const label = ((l.scopeSnapshot ?? {}) as { taxLabel?: unknown }).taxLabel;
    const taxLabel = typeof label === "string" && label.trim() ? label.trim() : null;
    if (taxLabel) labels.add(taxLabel);
    return { quoteLineId: l.id, taxPesewas: String(l.taxPesewas), taxLabel };
  });
  return {
    termsSnapshot: {
      source: "accepted quote",
      quoteReference: q.reference,
      quoteRevision: q.revision,
      termsVersion: q.termsVersion,
      contractRef: q.contractRef,
      acceptedAt: q.acceptedAt?.toISOString() ?? null,
      acceptanceReceivedAt: q.acceptanceReceivedAt?.toISOString() ?? null,
      wordingStatus: "pending accountant approval",
    },
    taxSnapshot: {
      source: "founder-entered on the accepted quote",
      currency: q.currency,
      subtotalPesewas: String(q.subtotalPesewas),
      taxPesewas: String(q.taxPesewas),
      totalPesewas: String(q.totalPesewas),
      labels: [...labels].sort(),
      lines: perLine,
      taxStatus: "pending accountant approval",
    },
  };
}
