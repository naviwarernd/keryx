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
};

export type BookingDetail = {
  booking: BookingDto & { version: number; organizationName: string; quoteReference: string; cancelledAt: Date | null; cancellationReason: string | null };
  /** Newest first. At most one is ISSUED; earlier ones are VOID. */
  invoices: InvoiceBilling[];
  /** Summary of the ISSUED invoice, or null when none is issued. */
  payment: PaymentSummary | null;
};
