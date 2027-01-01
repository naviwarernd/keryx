import type { BookingDto } from "@/modules/reservations/types";
import type { InvoiceBilling, InvoiceDto, PaymentStatus, PaymentSummary } from "@/modules/billing/types";

/** One row of the staff booking list. The payment status is derived from verified payments minus adjustments; it is never stored. */
export type BookingSummary = {
  id: string;
  reference: string;
  status: string;
  organizationId: string;
  organizationName: string;
  startDate: string;
  /** Exclusive end date. */
  endDate: string;
  confirmedAt: Date;
  version: number;
  invoice: Pick<InvoiceDto, "id" | "reference" | "state" | "totalPesewas" | "currency"> | null;
  paymentStatus: PaymentStatus | null;
  overpaid: boolean;
  awaitingVerification: number;
  /** Derived, not stored: a LIVE booking with an open incident on one of its placements. */
  blocked: boolean;
};

export type BookingDetail = {
  booking: BookingDto & { version: number; organizationName: string; quoteReference: string; cancelledAt: Date | null; cancellationReason: string | null };
  /** Newest first. At most one is ISSUED; earlier ones are VOID. */
  invoices: InvoiceBilling[];
  /** Summary of the ISSUED invoice, or null when none is issued. */
  payment: PaymentSummary | null;
};

// ---------------------------------------------------------------- B5 booking operations

export type BlockerDto = { code: string; message: string };

export type GatePortDto = {
  approved: boolean;
  /** CREATIVE_MODULE or REPORT_MODULE once B6 and B9 exist; MANUAL_RECORD or EXCEPTION for the audited admin stand-in; NONE when blocked. */
  source: "MODULE" | "MANUAL_RECORD" | "EXCEPTION" | "NONE";
  message: string;
  recordedAt: Date | null;
};

export type ScheduleDto = { operatingWindow: string; loopDescription: string | null; deviceReference: string; recordedBy: string; updatedAt: Date; version: number };
export type ActivationDto = { activatedAt: Date; confirmedBy: string; evidenceNote: string };
/**
 * Reminder only (ADR 0009, ADR 0014): the cancellation decision stores a declared amount and the refund or credit is recorded separately as a payment adjustment.
 * OUTSTANDING until the recorded adjustments of the matching kind equal the declared amount; EXCEEDS if they total more. Nothing is blocked and no money moves.
 */
export type RefundTrackingDto = { kind: "REFUND" | "CREDIT"; declaredPesewas: string; recordedPesewas: string; outstandingPesewas: string; state: "OUTSTANDING" | "SETTLED" | "EXCEEDS" };
export type CancellationDto = { refundTracking: RefundTrackingDto | null; reason: string; financialHandling: string; amountPesewas: string | null; releaseFrom: string; releasedReservations: number; keptReservations: number; cancelledBy: string; createdAt: Date };

export type IncidentDto = {
  id: string;
  placementId: string;
  state: "OPEN" | "RESOLVED";
  cause: string;
  affectedFrom: Date | null;
  affectedTo: Date | null;
  response: string | null;
  makegoodDecision: string | null;
  openedAt: Date;
  resolvedAt: Date | null;
  version: number;
};

/** Everything the UI needs to drive a booking: gates, records, per target blocker lists and the derived blocked flag. */
export type BookingOperations = {
  bookingId: string;
  status: string;
  version: number;
  startDate: string;
  endDate: string;
  /** Derived, not stored: LIVE with an open incident on one of its placements. */
  blocked: boolean;
  openIncidents: number;
  schedule: ScheduleDto | null;
  creative: GatePortDto;
  reportEvidence: GatePortDto;
  activation: ActivationDto | null;
  cancellation: CancellationDto | null;
  /** Allowed next targets with the blockers that currently stop each. CANCELLED never has blockers. */
  transitions: Array<{ target: string; blockers: BlockerDto[] }>;
  incidents: IncidentDto[];
};
