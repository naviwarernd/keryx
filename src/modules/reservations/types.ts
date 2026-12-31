import type { InvoiceDto } from "@/modules/billing/types";
import type { QuoteDetail } from "@/modules/quotes/types";

export type BookingLineDto = {
  id: string;
  quoteLineId: string;
  placementId: string;
  startDate: string;
  /** Exclusive end date. */
  endDate: string;
  bookedQuantity: number;
  /** Units committed to this line (keys such as PAID-01). Staff view only. */
  unitKeys: string[];
  unitRatePesewas: string;
  mediaPesewas: string;
  productionPesewas: string;
  discountPesewas: string;
  taxPesewas: string;
  amountPesewas: string;
  currency: string;
  scheduleSnapshot: unknown;
};

export type BookingDto = {
  id: string;
  reference: string;
  quoteId: string;
  organizationId: string;
  status: string;
  startDate: string;
  endDate: string;
  confirmedAt: Date;
  lines: BookingLineDto[];
};

/** Result of a confirm: the booking, the (now ACCEPTED) quote and the one invoice issued in the same transaction (B5). */
export type ConfirmResult = { booking: BookingDto; quote: QuoteDetail; invoice: InvoiceDto };

export type Replayable<T> = { data: T; replayed: boolean };

export type ExpireDueResult = { expiredQuotes: number; releasedHolds: number; expiredHolds: number };
