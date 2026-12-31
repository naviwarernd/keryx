import type { PaymentStatus } from "@/modules/billing/types";

/** Pure rules of the booking lifecycle (Release B5). No database and no clock: dates and counts are passed in. */

export type BookingStatus = "CONFIRMED" | "SCHEDULED" | "LIVE" | "COMPLETED" | "CANCELLED";
export type TransitionTarget = Exclude<BookingStatus, "CONFIRMED">;

/** CONFIRMED to SCHEDULED to LIVE to COMPLETED, and CANCELLED from any state that is not final. COMPLETED and CANCELLED are final. */
export const TRANSITIONS: Readonly<Record<BookingStatus, readonly TransitionTarget[]>> = {
  CONFIRMED: ["SCHEDULED", "CANCELLED"],
  SCHEDULED: ["LIVE", "CANCELLED"],
  LIVE: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export const canTransition = (from: BookingStatus, to: BookingStatus): boolean => (TRANSITIONS[from] as readonly BookingStatus[]).includes(to);

/** The next forward step, or null when the booking is final. */
export const nextForwardTarget = (from: BookingStatus): TransitionTarget | null => (from === "CONFIRMED" ? "SCHEDULED" : from === "SCHEDULED" ? "LIVE" : from === "LIVE" ? "COMPLETED" : null);

export type BlockerCode =
  | "INVOICE_MISSING"
  | "INVOICE_VOID"
  | "PAYMENT_NOT_PAID"
  | "CREATIVE_NOT_APPROVED"
  | "PLACEMENT_NOT_ELIGIBLE"
  | "OPEN_INCIDENT"
  | "SCHEDULE_NOT_RECORDED"
  | "START_DATE_NOT_REACHED"
  | "END_DATE_PASSED"
  | "END_DATE_NOT_PASSED"
  | "REPORT_EVIDENCE_NOT_APPROVED";

export type Blocker = { code: BlockerCode; message: string };

export type BlockerInput = {
  target: Exclude<TransitionTarget, "CANCELLED">;
  /** The current Africa/Accra calendar date. */
  today: string;
  startDate: string;
  /** Exclusive end date. */
  endDate: string;
  /** The live invoice state: ISSUED, VOID (only voided ones exist) or null (none). */
  invoice: "ISSUED" | "VOID" | null;
  /** Derived payment status of the ISSUED invoice. */
  paymentStatus: PaymentStatus | null;
  creativeApproved: boolean;
  reportEvidenceApproved: boolean;
  /** Placements of the booking that fail isPlacementEligibleForCommitments. */
  ineligiblePlacements: number;
  openIncidents: number;
  scheduleRecorded: boolean;
};

const b = (code: BlockerCode, message: string): Blocker => ({ code, message });

/** The Africa/Accra end rule: a booking has ended on its (exclusive) end date. */
export const hasEnded = (endDate: string, today: string): boolean => today >= endDate;
export const hasStarted = (startDate: string, today: string): boolean => today >= startDate;
/** A date inside the contracted half open range. */
export const withinContract = (date: string, startDate: string, endDate: string): boolean => date >= startDate && date < endDate;

/**
 * Everything that currently stops a booking moving to `target`, as a list the UI can show. An empty list means the move is allowed.
 * Payment counts only when the derived status of the ISSUED invoice is PAID: a missing or VOID invoice, PARTIAL, UNPAID and REFUNDED are all "not paid".
 * Computed from current data at read time, so a payment reversed after scheduling shows up as a blocker for LIVE.
 */
export function computeBlockers(input: BlockerInput): Blocker[] {
  const out: Blocker[] = [];
  if (input.target === "SCHEDULED" || input.target === "LIVE") {
    if (input.invoice === null) out.push(b("INVOICE_MISSING", "The booking has no invoice. Issue one first."));
    else if (input.invoice === "VOID") out.push(b("INVOICE_VOID", "The invoice is void. Reissue it and record verified payments."));
    else if (input.paymentStatus !== "PAID") out.push(b("PAYMENT_NOT_PAID", `The invoice is not fully paid by verified payments (status ${(input.paymentStatus ?? "UNPAID").toLowerCase()}).`));
    if (!input.creativeApproved) out.push(b("CREATIVE_NOT_APPROVED", "Creative approval is not recorded (the creative module is not yet available). An admin can record it manually with a reason."));
    if (input.ineligiblePlacements > 0) out.push(b("PLACEMENT_NOT_ELIGIBLE", "A placement is no longer eligible for commitments (approval expired or revoked, or the placement is paused)."));
    if (input.openIncidents > 0) out.push(b("OPEN_INCIDENT", "A placement has an open incident. Resolve it first."));
  }
  if (input.target === "SCHEDULED" && !input.scheduleRecorded) out.push(b("SCHEDULE_NOT_RECORDED", "Schedule readiness is not recorded (operating window and device or playlist reference)."));
  if (input.target === "LIVE") {
    if (!hasStarted(input.startDate, input.today)) out.push(b("START_DATE_NOT_REACHED", "The contracted start date has not arrived."));
    if (hasEnded(input.endDate, input.today)) out.push(b("END_DATE_PASSED", "The contracted dates have ended. A booking cannot go live after its end date."));
  }
  if (input.target === "COMPLETED") {
    if (!hasEnded(input.endDate, input.today)) out.push(b("END_DATE_NOT_PASSED", "The booking has not reached its end date yet (the end date is exclusive, Africa/Accra)."));
    if (!input.reportEvidenceApproved) out.push(b("REPORT_EVIDENCE_NOT_APPROVED", "Report or evidence approval is not recorded (the reporting module is not yet available). An admin can record an exception with a reason."));
  }
  return out;
}

/** Derived, never stored: a LIVE booking is blocked while any placement it runs on has an open incident. */
export const isBlocked = (status: BookingStatus, openIncidents: number): boolean => status === "LIVE" && openIncidents > 0;
