/** Fixed texts for the quote pages. Query codes are looked up here; nothing from the query string is printed as is. */

export const QUOTE_ERRORS: Record<string, string> = {
  VALIDATION_ERROR: "Review the details and try again. Every price is entered by you in whole pesewas, and nothing is defaulted.",
  VERSION_CONFLICT: "This quote changed since you opened it. The page now shows the latest state; check it and try again.",
  INVALID_TRANSITION: "That change is not allowed in the current state of the quote.",
  FORBIDDEN: "Your staff role cannot make this change.",
  INVENTORY_BLOCKED: "A placement on this quote is not eligible for commitments right now (approvals, capacity or state). Nothing was reserved.",
  AVAILABILITY_CONFLICT:
    "Not available: another hold or booking already covers those dates, or there are not enough sellable units. Nothing was held. Pick other dates or placements, or make an alternate enquiry with the client.",
  HOLD_REQUIRED: "There is no complete, unexpired hold for every line, so this cannot be confirmed. Place a hold first. Dates are never reserved silently at confirmation.",
  IDEMPOTENCY_CONFLICT: "That request key was already used for a different request. Reload the page and try again.",
  RESERVATION_CONFLICT: "An active reservation overlaps this change.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

export const QUOTE_NOTICES: Record<string, string> = {
  created: "Draft quote created.",
  saved: "Draft saved.",
  sent: "Quote sent. It is now frozen; changes need a new revision.",
  held: "Hold placed for every line.",
  "held-replayed": "That hold request was already processed. Nothing new was held.",
  released: "Hold released. The units are available again.",
  confirmed: "Quote accepted and booking confirmed.",
  "confirmed-replayed": "That confirmation was already processed. Showing the existing booking.",
  withdrawn: "Quote withdrawn. Any hold was released.",
  declined: "Quote marked as declined. Any hold was released.",
  amended: "New draft revision created.",
  linked: "Links saved.",
};

export const STATUS_WORDS: Record<string, string> = {
  DRAFT: "Draft",
  SENT: "Sent",
  ACCEPTED: "Accepted",
  DECLINED: "Declined",
  EXPIRED: "Expired",
  WITHDRAWN: "Withdrawn",
};

/** Whole pesewas (decimal string) as "GHS 1,234.56". Display only; stored and transported as integer pesewas. */
export function formatGhs(pesewas: string): string {
  const value = BigInt(pesewas);
  const whole = (value / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `GHS ${whole}.${(value % 100n).toString().padStart(2, "0")}`;
}

/** Field paths from the `fields` query value, filtered to a safe shape. */
export function fieldList(raw: string | string[] | undefined): string[] {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return (value ?? "")
    .split(",")
    .filter((f) => /^[A-Za-z0-9.]{1,40}$/.test(f))
    .slice(0, 8)
    .map((f) => {
      const m = /^lines\.(\d+)\.(\w+)$/.exec(f);
      return m ? `line ${Number(m[1]) + 1}, ${m[2]}` : f;
    });
}
