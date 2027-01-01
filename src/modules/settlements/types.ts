/**
 * B10 host statement types. Money is integer pesewas as bigint inside the calculator and a decimal string at the edges.
 * Dates are date-only strings (YYYY-MM-DD, Africa/Accra, end exclusive). Instants are ISO strings.
 */

export type SettlementStatus = "DRAFT" | "APPROVED" | "PAID";
export type PayoutMethod = "BANK" | "MOMO";

export type AgreementInput = {
  id: string;
  version: number;
  shareBps: number;
  signedConfirmed: boolean;
  effectiveFrom: string;
  /** Exclusive. Null means open ended. */
  effectiveTo: string | null;
  agreementReference: string;
  signedOn: string;
  allocationMethod: string;
};

/** One booking line of a booking that has at least one line on the site. Lines of other sites and walls stay in because they form the allocation denominator. */
export type LineInput = {
  id: string;
  siteId: string;
  placementId: string;
  format: "WALL" | "SCREEN";
  mediaPesewas: bigint;
  productionPesewas: bigint;
  discountPesewas: bigint;
  taxPesewas: bigint;
  /** media + production - discount + tax, as founder-entered on the quote. */
  amountPesewas: bigint;
  allocationRationale: string | null;
};

export type AdjustmentInput = {
  id: string;
  kind: "REFUND" | "CREDIT";
  amountPesewas: bigint;
  /** Instant the adjustment was recorded. It reduces the period it was recorded in. */
  recordedAt: string;
};

export type PaymentInput = {
  id: string;
  state: "REPORTED" | "VERIFIED" | "REJECTED" | "REVERSED";
  amountPesewas: bigint;
  verifiedAt: string | null;
  /** Full reference. It is masked to the last 4 characters in every output and never hashed alone. */
  reference: string;
  adjustments: AdjustmentInput[];
};

export type BookingInput = {
  id: string;
  reference: string;
  invoiceId: string;
  invoiceState: "ISSUED" | "VOID";
  invoiceTotalPesewas: bigint;
  lines: LineInput[];
  payments: PaymentInput[];
};

export type CalculatorInput = {
  siteId: string;
  /** First day of the calendar month, inclusive. */
  periodStart: string;
  /** First day of the next month, exclusive. */
  periodEnd: string;
  agreement: AgreementInput | null;
  bookings: BookingInput[];
};

export type BlockerCode =
  | "AGREEMENT_MISSING"
  | "AGREEMENT_UNSIGNED"
  | "AGREEMENT_NOT_EFFECTIVE"
  | "NEGATIVE_NET_NEEDS_MANUAL_REVIEW"
  | "INVOICE_TOTAL_MISMATCH"
  | "INVOICE_VOID_WITH_RECEIPTS"
  | "REFUND_EXCEEDS_PAYMENT";

export type Blocker = { code: BlockerCode; message: string; bookingId?: string };

export type ExclusionReason =
  | "PAYMENT_REPORTED"
  | "PAYMENT_REJECTED"
  | "PAYMENT_REVERSED"
  | "OUTSIDE_PERIOD"
  | "WALL_PLACEMENT"
  | "TAX_AND_PRODUCTION"
  | "NO_ATTRIBUTABLE_MEDIA";

export type Exclusion = {
  reason: ExclusionReason;
  bookingId: string;
  paymentId?: string;
  lineId?: string;
  paymentReference?: string;
  /** Pesewas excluded where an amount applies, otherwise null. */
  amountPesewas: string | null;
};

export type Warning = { code: "PAYMENT_AWAITING_VERIFICATION" | "ALLOCATION_RATIONALE_MISSING"; message: string; bookingId: string; paymentId?: string };

export type BreakdownRow = {
  kind: "RECEIPT" | "DEDUCTION";
  bookingId: string;
  bookingReference: string;
  paymentId: string;
  paymentReference: string;
  adjustmentId: string | null;
  adjustmentKind: "REFUND" | "CREDIT" | null;
  lineId: string;
  placementId: string;
  /** Date (Accra) that attributes the row to this period. */
  attributedOn: string;
  /** Total cash effect of the payment or adjustment on this line (media, production and tax). */
  lineShareOfCashPesewas: string;
  /** Attributable media part. */
  attributablePesewas: string;
  /** Tax and production part left out. */
  excludedTaxProductionPesewas: string;
  allocationRationale: string | null;
};

export type CalculatorResult = {
  calculatorVersion: string;
  inputHash: string;
  siteId: string;
  periodStart: string;
  periodEnd: string;
  status: "OK" | "BLOCKED";
  blockers: Blocker[];
  warnings: Warning[];
  shareBps: number | null;
  agreementId: string | null;
  allocationMethod: string | null;
  grossAttributablePesewas: string;
  deductionsPesewas: string;
  shareBasePesewas: string;
  /** Null while the agreement is missing, unsigned or not effective. */
  sharePesewas: string | null;
  roundingRule: string;
  breakdown: BreakdownRow[];
  exclusions: Exclusion[];
  includedPaymentIds: string[];
};

// ---------------------------------------------------------------- service views

export type ReportReconciliation = {
  bookingId: string;
  bookingReference: string;
  /** MODULE: a published B9 report covers the contract. EXCEPTION: an admin recorded the audited exception. NONE: neither. Read-only, never used in money arithmetic. */
  source: "MODULE" | "EXCEPTION" | "NONE";
  message: string;
  recordedAt: string | null;
};

/** The stored `settlement.snapshot`: the full calculation, the inputs that identify it and the read-only report reconciliation. */
export type SettlementSnapshot = {
  calculation: CalculatorResult;
  site: { id: string; internalName: string; publicTitle: string };
  agreement: AgreementInput | null;
  reports: ReportReconciliation[];
  computedAt: string;
  revisionReason?: string;
};

export type AgreementDto = AgreementInput & { siteId: string; createdBy: string; createdAt: string };

export type SettlementDto = {
  id: string;
  siteId: string;
  siteName: string | null;
  periodStart: string;
  periodEnd: string;
  revision: number;
  supersedesId: string | null;
  status: SettlementStatus;
  shareBps: number;
  attributableReceiptsPesewas: string;
  amountDuePesewas: string;
  allocationMethod: string;
  hostAgreementId: string | null;
  inputHash: string | null;
  calculatorVersion: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  version: number;
};

export type PayoutDto = {
  id: string;
  method: PayoutMethod;
  /** Masked: last 4 characters only. The full reference stays in the database. */
  externalReferenceMasked: string;
  paidOn: string;
  amountPesewas: string;
  partialReason: string | null;
  recordedBy: string;
  createdAt: string;
};

export type SettlementDetail = {
  settlement: SettlementDto;
  snapshot: SettlementSnapshot | null;
  agreement: AgreementDto | null;
  payout: PayoutDto | null;
  /** Payouts already recorded against earlier revisions of this site and month. Zero for revision 1. */
  previouslyPaidPesewas: string;
  /** Amount due minus previously paid. Zero or negative means no payout is needed (an overpayment, when negative, is settled by hand). */
  netRemainingPesewas: string;
  /** DRAFT only: the result of recomputing now. `stale` is true when current inputs differ from the stored draft, so it must be recomputed before approval. */
  live: { inputHash: string; status: "OK" | "BLOCKED"; blockers: Blocker[]; reportedPayments: number; stale: boolean } | null;
  revisions: Array<{ id: string; revision: number; status: SettlementStatus; amountDuePesewas: string }>;
  timeline: Array<{ id: string; action: string; actorId: string | null; metadata: unknown; occurredAt: string }>;
};

export type StatementPreview = {
  site: { id: string; internalName: string; publicTitle: string };
  period: string;
  existing: Array<{ id: string; revision: number; status: SettlementStatus }>;
  calculation: CalculatorResult;
  agreement: AgreementInput | null;
  reports: ReportReconciliation[];
};

export type CreateSettlementResult = { created: boolean; settlement: SettlementDto | null; preview: StatementPreview };
