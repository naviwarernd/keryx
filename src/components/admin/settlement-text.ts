/** Fixed staff-facing text for the B10 settlement pages. Notices and errors are looked up by allowlisted code, never taken from the URL. */

export const MANUAL_NOTICE = "Prepared manually. No transfer is made by this system. Hosts have no login and nothing is sent to them.";

export const SETTLEMENT_NOTICES: Record<string, string> = {
  created: "Draft statement created.",
  recomputed: "Statement recomputed from current records.",
  approved: "Statement approved. Its inputs are now frozen.",
  paid: "Manual payout recorded. Nothing was transferred by this system.",
  revision: "Correction revision created as a new draft.",
  "agreement-saved": "Host agreement recorded as a new version.",
  "renewal-started": "Renewal quote draft started.",
  "renewal-existing": "A renewal quote already exists for this request.",
};

export const SETTLEMENT_ERRORS: Record<string, string> = {
  VERSION_CONFLICT: "This statement changed since you opened it. The page now shows the latest version. Check it and try again.",
  INVALID_TRANSITION: "That step is not allowed from the current state.",
  VALIDATION_ERROR: "Review the fields and try again.",
  TRANSITION_BLOCKED: "The statement is blocked. Nothing was changed. The blockers are listed on this page. If reported payments are awaiting verification, verify or reject them, or tick the confirmation to approve without them.",
  IDEMPOTENCY_CONFLICT: "That request was already used with different details. Reload and try again.",
  FORBIDDEN: "You do not have access to do that.",
  BLOCKED: "No statement was created because the calculation is blocked. The blockers are listed below.",
};

export const SETTLEMENT_FIELD_WORDS: Record<string, string> = {
  siteId: "site",
  period: "month",
  shareBps: "host share (basis points)",
  effectiveFrom: "effective from",
  effectiveTo: "effective to",
  agreementReference: "agreement reference",
  signedOn: "signed on",
  signedConfirmed: "signed confirmation",
  allocationMethod: "allocation method",
  method: "payout method",
  externalReference: "bank or mobile money reference",
  paidOn: "paid on",
  amountPesewas: "amount",
  partialReason: "reason for a partial payout",
  reason: "correction reason",
  expectedVersion: "statement version",
  expectedInputHash: "input hash",
};

export const STATUS_WORDS: Record<string, string> = { DRAFT: "Draft", APPROVED: "Approved", PAID: "Paid (manual record)" };

export const BLOCKER_WORDS: Record<string, string> = {
  AGREEMENT_MISSING: "No host agreement recorded",
  AGREEMENT_UNSIGNED: "Agreement not confirmed as signed",
  AGREEMENT_NOT_EFFECTIVE: "Agreement does not cover the whole month",
  NEGATIVE_NET_NEEDS_MANUAL_REVIEW: "Negative net: needs manual review",
  INVOICE_TOTAL_MISMATCH: "Invoice total differs from the quote lines",
  INVOICE_VOID_WITH_RECEIPTS: "Void invoice with receipts",
  REFUND_EXCEEDS_PAYMENT: "Refund exceeds payment",
};

export const EXCLUSION_WORDS: Record<string, string> = {
  PAYMENT_REPORTED: "Payment only reported, not verified",
  PAYMENT_REJECTED: "Payment rejected",
  PAYMENT_REVERSED: "Payment reversed",
  OUTSIDE_PERIOD: "Verified outside this month",
  WALL_PLACEMENT: "Wall placement (screen statements only)",
  TAX_AND_PRODUCTION: "Tax and production",
  NO_ATTRIBUTABLE_MEDIA: "No attributable media amount",
};

export const AUDIT_WORDS: Record<string, string> = {
  SETTLEMENT_DRAFT_CREATED: "Draft created",
  SETTLEMENT_RECOMPUTED: "Recomputed",
  SETTLEMENT_REVISION_CREATED: "Correction revision created",
  SETTLEMENT_APPROVED: "Approved",
  SETTLEMENT_PAYOUT_RECORDED: "Manual payout recorded",
  SETTLEMENT_DOWNLOADED: "Downloaded",
};

/** YYYY-MM of the previous calendar month in Africa/Accra (UTC+0). */
export function previousMonth(now = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}
