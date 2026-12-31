import type { ADJUSTMENT_KINDS, INVOICE_STATES, PAYMENT_METHODS, PAYMENT_STATES } from "@/db/schema/commercial";

export type InvoiceState = (typeof INVOICE_STATES)[number];
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type PaymentState = (typeof PAYMENT_STATES)[number];
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

/** Derived, never stored and never client-mutable. REFUNDED means every verified peso was refunded or credited back. */
export type PaymentStatus = "UNPAID" | "PARTIAL" | "PAID" | "REFUNDED";

/** Money is integer pesewas (GHS). In JSON every pesewa amount is a decimal string. */
export type Money = string;

export type PaymentDto = {
  id: string;
  invoiceId: string;
  method: PaymentMethod;
  provider: string;
  /** The reference as the payer reported it. Staff view only: never written to audit rows or logs. */
  reference: string;
  amountPesewas: Money;
  currency: string;
  reportedAt: Date;
  verifiedBy: string | null;
  verifiedAt: Date | null;
  clearanceRef: string | null;
  reversedAt: Date | null;
  decisionReason: string | null;
  state: PaymentState;
  version: number;
  /** Net of refunds and credits recorded against this payment. */
  adjustedPesewas: Money;
};

export type AdjustmentDto = {
  id: string;
  invoiceId: string;
  paymentRecordId: string;
  kind: AdjustmentKind;
  amountPesewas: Money;
  currency: string;
  reason: string;
  externalRef: string | null;
  recordedBy: string;
  createdAt: Date;
};

export type PaymentSummary = {
  status: PaymentStatus;
  totalPesewas: Money;
  /** Sum of VERIFIED payments. */
  verifiedPesewas: Money;
  /** Sum of refunds and credits. */
  adjustedPesewas: Money;
  /** Verified minus adjustments. */
  netPesewas: Money;
  /** What is still owed to reach the invoice total (0 when paid or overpaid). */
  outstandingPesewas: Money;
  overpaid: boolean;
  overpaidByPesewas: Money;
  /** Reported payments awaiting verification. They never count towards the status. */
  awaitingVerification: number;
};

export type InvoiceDto = {
  id: string;
  bookingId: string;
  reference: string;
  state: InvoiceState;
  currency: string;
  subtotalPesewas: Money;
  taxPesewas: Money;
  totalPesewas: Money;
  termsSnapshot: unknown;
  taxSnapshot: unknown;
  issuedAt: Date;
  issuedBy: string;
  voidedAt: Date | null;
  voidReason: string | null;
  version: number;
};

export type InvoiceBilling = {
  invoice: InvoiceDto;
  payments: PaymentDto[];
  adjustments: AdjustmentDto[];
  summary: PaymentSummary;
};
