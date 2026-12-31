import type { QUOTE_LINE_FORMATS, QUOTE_STATUSES } from "@/db/schema/commercial";

export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export type LineFormat = (typeof QUOTE_LINE_FORMATS)[number];

/** Shown on every conditional quote, in the staff UI and on the stored quote. */
export const CONDITIONAL_LABEL = "subject to approvals and site availability";

/** Bounds on explicit founder input. */
export const MAX_LINES_PER_QUOTE = 20;
export const MAX_LINE_QUANTITY = 32;
export const MAX_LINE_DAYS = 731;
export const DEFAULT_HOLD_HOURS = 48;
export const MAX_HOLD_HOURS = 720;
export const MAX_PAGE = 100;

/** Money is integer pesewas (GHS). In JSON every pesewa amount is a decimal string, never a float. */
export type Money = string;

export type LineDto = {
  id: string;
  placementId: string | null;
  format: LineFormat;
  startDate: string;
  /** Exclusive end date (the first day the line no longer runs). */
  endDate: string;
  quantity: number;
  unitRatePesewas: Money;
  mediaPesewas: Money;
  productionPesewas: Money;
  discountPesewas: Money;
  taxPesewas: Money;
  amountPesewas: Money;
  currency: string;
  taxLabel: string | null;
  scopeSnapshot: unknown;
  allocationRationale: string | null;
  /** True when this line has no placement or its placement is not eligible for commitments. */
  conditional: boolean;
};

export type QuoteSummary = {
  id: string;
  reference: string;
  status: QuoteStatus;
  revision: number;
  organizationId: string;
  organizationName: string;
  leadId: string | null;
  conditional: boolean;
  conditionalLabel: string | null;
  validUntil: Date | null;
  currency: string;
  subtotalPesewas: Money;
  taxPesewas: Money;
  totalPesewas: Money;
  holdDurationHours: number;
  lineCount: number;
  version: number;
  updatedAt: Date;
};

export type QuoteHoldDto = { lineId: string; unitKey: string; startDate: string; endDate: string; holdExpiresAt: Date };

export type QuoteDetail = {
  quote: Omit<QuoteSummary, "lineCount" | "organizationName"> & {
    supersedesQuoteId: string | null;
    supersededByQuoteId: string | null;
    sentAt: Date | null;
    closedAt: Date | null;
    closedReason: string | null;
    acceptedAt: Date | null;
    acceptedBy: string | null;
    termsVersion: string | null;
    contractRef: string | null;
    acceptanceReceivedAt: Date | null;
    acceptanceNote: string | null;
    createdBy: string;
    createdAt: Date;
  };
  organization: { id: string; displayName: string };
  lines: LineDto[];
  holds: QuoteHoldDto[];
  timeline: Array<{ id: string; action: string; actorType: string; occurredAt: Date; metadata: unknown }>;
  /** Statuses this quote may move to next (the state machine, for the UI). */
  allowedTransitions: QuoteStatus[];
};

export type AvailabilityResult = {
  /** Always true: the reservation transaction is the only arbiter. */
  indicative: true;
  placementId: string;
  format: LineFormat;
  startDate: string;
  endDate: string;
  eligible: boolean;
  sellableUnits: number;
  availableUnits: number;
  heldUnits: number;
  committedUnits: number;
};
