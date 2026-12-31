import { createHash } from "node:crypto";
import type {
  AdjustmentInput,
  BookingInput,
  BreakdownRow,
  Blocker,
  CalculatorInput,
  CalculatorResult,
  Exclusion,
  LineInput,
  PaymentInput,
  Warning,
} from "./types";

/**
 * Pure host statement calculator (B10, ADR 0013). Integer pesewas as bigint, no database, no clock, no tax rate, no default share.
 *
 * Rules:
 *  - Only VERIFIED payments count. REPORTED, REJECTED and REVERSED payments never enter the arithmetic.
 *  - A payment is attributed to the calendar month (Africa/Accra) of its verified date. A refund or credit is attributed to the month it
 *    was recorded. There is no accrual guessing, so a refund recorded after the month of the payment reduces the later statement.
 *  - A cash amount X (a payment or an adjustment) is split across ALL lines of the booking in proportion to the founder-entered line
 *    amounts (the quote allocation): line share = floor(X * line.amount / invoice total). Only SCREEN lines on this site are attributable.
 *  - Within a line only media after discount is attributable: floor(X * (media - discount) / invoice total). Tax and production come from the
 *    founder-entered snapshot and are never recomputed.
 *  - share = floor(share base * share_bps / 10000). Receipt divisions and the share floor, deduction divisions (refunds and credits) ceil, so
 *    rounding never pays a host more than the arithmetic: receipts are never overstated and deductions are never understated.
 *  - A negative share base (deductions above receipts) is BLOCKED for manual review. It is never carried over or silently floored to zero.
 */
export const CALCULATOR_VERSION = "b10-2";
export const ROUNDING_RULE = "Receipt divisions floor and refund or credit divisions ceil to whole pesewas, so rounding never favours the host. Share = floor(share base x share_bps / 10000).";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Africa/Accra is UTC+0 all year with no daylight saving, so the local date is the UTC date. */
export function accraDate(instant: string): string {
  const ms = Date.parse(instant);
  if (!Number.isFinite(ms)) throw new RangeError("invalid instant");
  return new Date(ms).toISOString().slice(0, 10);
}

/** The calendar month `YYYY-MM` as an inclusive start and exclusive end date. */
export function monthPeriod(month: string): { periodStart: string; periodEnd: string } {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new RangeError("period must be a calendar month YYYY-MM");
  const year = Number(m[1]);
  const mon = Number(m[2]);
  const next = mon === 12 ? `${year + 1}-01` : `${year}-${String(mon + 1).padStart(2, "0")}`;
  return { periodStart: `${month}-01`, periodEnd: `${next}-01` };
}

export function maskReference(reference: string): string {
  const r = reference.trim();
  return r.length > 4 ? `***${r.slice(-4)}` : "***";
}

/** share = floor(base * bps / 10000) in integer pesewas. */
export function shareOf(base: bigint, shareBps: number): bigint {
  if (!Number.isInteger(shareBps) || shareBps < 0 || shareBps > 10_000) throw new RangeError("share_bps must be an integer from 0 to 10000");
  if (base < 0n) throw new RangeError("share base cannot be negative");
  return (base * BigInt(shareBps)) / 10_000n;
}

const floorShare = (amount: bigint, part: bigint, total: bigint): bigint => (amount * part) / total;
const ceilShare = (amount: bigint, part: bigint, total: bigint): bigint => (amount * part + total - 1n) / total;
const sum = (values: bigint[]): bigint => values.reduce((a, b) => a + b, 0n);
const mediaNet = (l: LineInput): bigint => (l.mediaPesewas > l.discountPesewas ? l.mediaPesewas - l.discountPesewas : 0n);

function canonical(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

const byId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Stable SHA-256 over every input that can change the result. Order of the input arrays does not matter. Payment references enter
 * only in masked form, so the hash and anything derived from it never carries a full reference.
 */
export function inputHash(input: CalculatorInput): string {
  const normalised = {
    calculatorVersion: CALCULATOR_VERSION,
    siteId: input.siteId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    agreement: input.agreement,
    bookings: [...input.bookings].sort(byId).map((b) => ({
      ...b,
      lines: [...b.lines].sort(byId),
      payments: [...b.payments].sort(byId).map((p) => ({ ...p, reference: maskReference(p.reference), adjustments: [...p.adjustments].sort(byId) })),
    })),
  };
  return createHash("sha256").update(JSON.stringify(canonical(normalised))).digest("hex");
}

function assertPeriod(start: string, end: string): void {
  if (!DATE.test(start) || !DATE.test(end)) throw new RangeError("period dates must be YYYY-MM-DD");
  const expected = monthPeriod(start.slice(0, 7));
  if (start !== expected.periodStart || end !== expected.periodEnd) throw new RangeError("period must be exactly one calendar month");
}

function agreementBlocker(input: CalculatorInput): Blocker | null {
  const a = input.agreement;
  if (!a) return { code: "AGREEMENT_MISSING", message: "No host agreement is recorded for this site." };
  if (!Number.isInteger(a.shareBps) || a.shareBps < 0 || a.shareBps > 10_000) throw new RangeError("share_bps must be an integer from 0 to 10000");
  if (!a.signedConfirmed) return { code: "AGREEMENT_UNSIGNED", message: "The host agreement is not confirmed as signed." };
  const covers = a.effectiveFrom <= input.periodStart && (a.effectiveTo === null || a.effectiveTo >= input.periodEnd);
  if (!covers) return { code: "AGREEMENT_NOT_EFFECTIVE", message: "The host agreement does not cover the whole statement period." };
  return null;
}

export function calculateStatement(input: CalculatorInput): CalculatorResult {
  assertPeriod(input.periodStart, input.periodEnd);
  const inPeriod = (instant: string): boolean => {
    const d = accraDate(instant);
    return d >= input.periodStart && d < input.periodEnd;
  };

  const blockers: Blocker[] = [];
  const warnings: Warning[] = [];
  const exclusions: Exclusion[] = [];
  const breakdown: BreakdownRow[] = [];
  const included = new Set<string>();
  const rationaleWarned = new Set<string>();

  const agreementProblem = agreementBlocker(input);
  if (agreementProblem) blockers.push(agreementProblem);

  for (const booking of [...input.bookings].sort(byId)) {
    const siteLines = booking.lines.filter((l) => l.siteId === input.siteId).sort(byId);
    if (siteLines.length === 0) continue;
    processBooking(booking, siteLines);
  }

  function processBooking(booking: BookingInput, siteLines: LineInput[]): void {
    const screenLines = siteLines.filter((l) => l.format === "SCREEN");
    const wallLines = siteLines.filter((l) => l.format === "WALL");
    const allLines = [...booking.lines].sort(byId);
    const total = booking.invoiceTotalPesewas;
    let relevant = false;
    let mismatchReported = false;

    const spread = (kind: "RECEIPT" | "DEDUCTION", payment: PaymentInput, cash: bigint, attributedOn: string, adjustment: AdjustmentInput | null): void => {
      relevant = true;
      if (sum(allLines.map((l) => l.amountPesewas)) !== total || total <= 0n) {
        if (!mismatchReported) {
          mismatchReported = true;
          blockers.push({ code: "INVOICE_TOTAL_MISMATCH", bookingId: booking.id, message: `Invoice total does not equal the sum of the booking lines for booking ${booking.reference}.` });
        }
        return;
      }
      for (const line of screenLines) {
        const divide = kind === "DEDUCTION" ? ceilShare : floorShare;
        const lineShare = divide(cash, line.amountPesewas, total);
        const attributable = divide(cash, mediaNet(line), total);
        breakdown.push({
          kind,
          bookingId: booking.id,
          bookingReference: booking.reference,
          paymentId: payment.id,
          paymentReference: maskReference(payment.reference),
          adjustmentId: adjustment?.id ?? null,
          adjustmentKind: adjustment?.kind ?? null,
          lineId: line.id,
          placementId: line.placementId,
          attributedOn,
          lineShareOfCashPesewas: lineShare.toString(),
          attributablePesewas: attributable.toString(),
          excludedTaxProductionPesewas: (lineShare - attributable).toString(),
          allocationRationale: line.allocationRationale,
        });
        if (kind === "RECEIPT" && line.allocationRationale === null && !rationaleWarned.has(line.id)) {
          rationaleWarned.add(line.id);
          warnings.push({ code: "ALLOCATION_RATIONALE_MISSING", bookingId: booking.id, message: `Booking line ${line.id} has no allocation rationale.` });
        }
      }
    };

    for (const payment of [...booking.payments].sort(byId)) {
      const ref = maskReference(payment.reference);
      if (payment.state !== "VERIFIED") {
        // Never in the arithmetic. REPORTED is surfaced as unknown so the founder can verify or reject it before approving.
        const reason = payment.state === "REPORTED" ? "PAYMENT_REPORTED" : payment.state === "REJECTED" ? "PAYMENT_REJECTED" : "PAYMENT_REVERSED";
        exclusions.push({ reason, bookingId: booking.id, paymentId: payment.id, paymentReference: ref, amountPesewas: payment.amountPesewas.toString() });
        if (payment.state === "REPORTED") {
          warnings.push({ code: "PAYMENT_AWAITING_VERIFICATION", bookingId: booking.id, paymentId: payment.id, message: "A reported payment is awaiting verification and is not counted." });
        }
        continue;
      }
      if (!payment.verifiedAt) throw new RangeError("a VERIFIED payment must carry a verified instant");
      if (payment.adjustments.reduce((a, x) => a + x.amountPesewas, 0n) > payment.amountPesewas) {
        blockers.push({ code: "REFUND_EXCEEDS_PAYMENT", bookingId: booking.id, message: "Refunds and credits exceed the verified payment." });
      }
      if (booking.invoiceState === "VOID") {
        blockers.push({ code: "INVOICE_VOID_WITH_RECEIPTS", bookingId: booking.id, message: `Booking ${booking.reference} has a verified payment on a void invoice.` });
        continue;
      }

      if (inPeriod(payment.verifiedAt)) {
        included.add(payment.id);
        const before = breakdown.length;
        spread("RECEIPT", payment, payment.amountPesewas, accraDate(payment.verifiedAt), null);
        if (screenLines.length > 0 && breakdown.length > before) {
          const rows = breakdown.slice(before);
          const excluded = sum(rows.map((r) => BigInt(r.excludedTaxProductionPesewas)));
          if (excluded > 0n) exclusions.push({ reason: "TAX_AND_PRODUCTION", bookingId: booking.id, paymentId: payment.id, paymentReference: ref, amountPesewas: excluded.toString() });
          if (sum(rows.map((r) => BigInt(r.attributablePesewas))) === 0n) {
            exclusions.push({ reason: "NO_ATTRIBUTABLE_MEDIA", bookingId: booking.id, paymentId: payment.id, paymentReference: ref, amountPesewas: null });
          }
        }
      } else {
        exclusions.push({ reason: "OUTSIDE_PERIOD", bookingId: booking.id, paymentId: payment.id, paymentReference: ref, amountPesewas: payment.amountPesewas.toString() });
      }

      for (const adj of [...payment.adjustments].sort(byId)) {
        if (!inPeriod(adj.recordedAt)) continue;
        included.add(payment.id);
        spread("DEDUCTION", payment, adj.amountPesewas, accraDate(adj.recordedAt), adj);
      }
    }

    if (relevant) {
      for (const line of wallLines) {
        exclusions.push({ reason: "WALL_PLACEMENT", bookingId: booking.id, lineId: line.id, amountPesewas: null });
      }
    }
  }

  const gross = sum(breakdown.filter((r) => r.kind === "RECEIPT").map((r) => BigInt(r.attributablePesewas)));
  const deductions = sum(breakdown.filter((r) => r.kind === "DEDUCTION").map((r) => BigInt(r.attributablePesewas)));
  const base = gross - deductions;
  if (base < 0n) {
    blockers.push({ code: "NEGATIVE_NET_NEEDS_MANUAL_REVIEW", message: "Refunds and credits exceed attributable receipts for this period. Needs manual review." });
  }

  const share = !agreementProblem && base >= 0n && input.agreement ? shareOf(base, input.agreement.shareBps) : null;
  return {
    calculatorVersion: CALCULATOR_VERSION,
    inputHash: inputHash(input),
    siteId: input.siteId,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    status: blockers.length === 0 ? "OK" : "BLOCKED",
    blockers,
    warnings,
    shareBps: input.agreement && !agreementProblem ? input.agreement.shareBps : null,
    agreementId: input.agreement?.id ?? null,
    allocationMethod: input.agreement?.allocationMethod ?? null,
    grossAttributablePesewas: gross.toString(),
    deductionsPesewas: deductions.toString(),
    shareBasePesewas: base.toString(),
    sharePesewas: share === null ? null : share.toString(),
    roundingRule: ROUNDING_RULE,
    breakdown,
    exclusions,
    includedPaymentIds: [...included].sort(),
  };
}
