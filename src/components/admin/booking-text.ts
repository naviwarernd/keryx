/** Fixed texts for the booking, invoice and incident pages. Query codes are looked up here; nothing from the query string is printed as is. */

export const BOOKING_ERRORS: Record<string, string> = {
  VALIDATION_ERROR: "Review the details and try again. Amounts are whole pesewas, reasons are required, and nothing is defaulted.",
  VERSION_CONFLICT: "This record changed since you opened it. The page now shows the latest state; check it and try again.",
  INVALID_TRANSITION: "That change is not allowed in the current state.",
  TRANSITION_BLOCKED: "The booking cannot make that move yet. Nothing was changed. The blockers are listed in the next-step panel.",
  FORBIDDEN: "Your staff role cannot make this change.",
  INVENTORY_BLOCKED: "A placement on this booking is not eligible for commitments right now (approvals, capacity, state or an open incident).",
  DUPLICATE_PAYMENT: "A payment with the same method and reference is already recorded. Nothing was added.",
  REFUND_EXCEEDS_NET: "That refund or credit is more than the verified net of the payment or invoice. Nothing was recorded.",
  AVAILABILITY_CONFLICT: "Those dates are not available.",
  RESERVATION_CONFLICT: "An active reservation overlaps this change.",
  IDEMPOTENCY_CONFLICT: "That request key was already used for a different request. Reload the page and try again.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

export const BOOKING_NOTICES: Record<string, string> = {
  "payment-recorded": "Payment recorded as reported. It does not count until an admin verifies cleared funds.",
  "payment-verified": "Payment verified against cleared funds.",
  "payment-rejected": "Payment rejected.",
  "payment-reversed": "Payment reversed.",
  "adjustment-recorded": "Refund or credit recorded. No money was moved by Keryx.",
  "invoice-voided": "Invoice voided. The record is kept.",
  "invoice-reissued": "A new invoice was issued from the accepted quote.",
  "schedule-saved": "Schedule readiness saved.",
  "creative-recorded": "Creative approval recorded manually. This stands in for the creative module until it exists.",
  "report-exception-recorded": "Report and evidence exception recorded.",
  scheduled: "Booking scheduled.",
  live: "Activation confirmed. The booking is live.",
  completed: "Booking completed.",
  cancelled: "Booking cancelled. Future dates were released; elapsed dates stay committed.",
  "incident-opened": "Incident opened.",
  "incident-resolved": "Incident resolved.",
};

export const BOOKING_STATUS_WORDS: Record<string, string> = {
  CONFIRMED: "Confirmed",
  SCHEDULED: "Scheduled",
  LIVE: "Live",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
};

export const PAYMENT_STATUS_WORDS: Record<string, string> = {
  UNPAID: "Unpaid",
  PARTIAL: "Partly paid",
  PAID: "Paid",
  REFUNDED: "Refunded",
};

export const PAYMENT_STATE_WORDS: Record<string, string> = {
  REPORTED: "Reported, not verified",
  VERIFIED: "Verified",
  REJECTED: "Rejected",
  REVERSED: "Reversed",
};

export const TARGET_WORDS: Record<string, string> = {
  SCHEDULED: "Schedule booking",
  LIVE: "Confirm activation",
  COMPLETED: "Complete booking",
  CANCELLED: "Cancel booking",
};

export const FINANCIAL_WORDS: Record<string, string> = {
  NO_REFUND_DUE: "No refund due",
  REFUND_REQUIRED: "Refund required",
  CREDIT: "Credit",
};
