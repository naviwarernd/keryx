# ADR 0008: Quote, hold and confirm transaction design

Status: accepted for B4 (0.15.0)

## Decisions
- **Lock order.** Hold locks the quote row, then every sellable ACTIVE unit of the quote's placements ordered by (placement id, unit key, unit id) with `FOR UPDATE`. Lines are processed in (placement, start, end, id) order. A single fixed order means two holds cannot deadlock on each other. Confirm locks the quote, then its HELD rows.
- **Arbiter.** The reservation transaction and the `reservation_active_exclusion` constraint decide availability. `GET /api/v1/admin/availability` is bounded and indicative. SQLSTATE 23P01 or a capacity shortfall rolls back the whole transaction and returns 409 `AVAILABILITY_CONFLICT` with an alternate-enquiry hint. Host units are never allocated.
- **Expiry.** Due HELD rows are expired explicitly under the unit locks, with `now` passed as a parameter. No constraint uses `NOW()`. Expiry also runs on read and write, from an admin action and from `GET /api/cron/expire-holds` (404 without `CRON_SECRET`, constant-time bearer, bounded batch, counts only, not scheduled in `vercel.json`). `hold_expires_at` is an explicit UTC instant: now plus the quote's `hold_duration_hours` (48 unless the founder sets another value, 1 to 720).
- **Retries.** 40001, 40P01 and a reference collision retry up to 4 attempts.
- **Idempotency.** `Idempotency-Key` is optional. Scope is `quote.hold|release|confirm:<id>`, payload hash is SHA-256 over the canonical JSON of action, id and body, TTL 24 hours, storage reuses the lead idempotency table. A replay returns the first response (`Idempotent-Replay: true`); the same key with another body is `IDEMPOTENCY_CONFLICT`. A failed hold stores nothing (the claim rolls back with the transaction), so a retry re-evaluates.
- **Confirm.** Requires a SENT, non-conditional, valid quote, a complete unexpired HELD set (else `HOLD_REQUIRED`, nothing changes), eligible placements (else `INVENTORY_BLOCKED`) and admin-entered written acceptance (`terms_version`, `contract_ref`, `acceptance_received_at` between send time and now). The quote becomes ACCEPTED, one booking (unique `quote_id`) with line snapshots is inserted and the HELD rows are updated in place to COMMITTED, so there is no gap. A repeat with the same proof returns the existing booking; different proof is refused. An expired hold fails closed and never reserves new dates. Invoices are created in B5 after confirm returns; this release creates none.
- **Revisions.** Amending creates a new quote row (`supersedes_quote_id`, one successor). Prices are cleared and re-entered. Amending a SENT quote withdraws it and releases its holds in the same transaction. Accepted totals never change (trigger from 0003, plus `quote_state_machine`).
- **Pricing.** The founder enters every amount per line. No default price, no catalog price, no tax calculation. Line amount = media + production - discount + tax in integer pesewas, validated in bigint; JSON carries decimal strings; currency GHS.
- **Conditional quotes.** A missing or ineligible placement makes a quote conditional. It is labelled "subject to approvals and site availability", cannot be held or confirmed and never creates a booking or payment request.
- **Links.** A lead and an organization are linked to a quote only by explicit audited admin actions (quote side, ADR 0006). Nothing merges by contact details.
- **Cancellation.** B4 supports releasing HELD rows and withdrawing a quote. Booking cancellation belongs to B5. Delivered dates are never freed.

## Resolved spec ambiguities
- "Send ... and eligible hold (optional)": send and hold are separate actions; hold needs a SENT quote because draft lines are freely rewritten.
- "Written acceptance with proof": the proof is a reference and a timestamp entered by an admin, not an uploaded file (uploads are B6).
- Audit metadata holds ids, counts, codes and amounts only. Notes, reasons, terms and contract references are stored on the quote but never copied to the audit log.

## Consequences
- Only PostgreSQL provides the arbitration, so `btree_gist` must be confirmed on Neon before deployment (ADR 0005).
- The service tests run on PostgreSQL 17 and 18.
