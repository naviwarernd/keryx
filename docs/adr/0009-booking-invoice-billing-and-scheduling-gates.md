# ADR 0009: Booking, invoice and billing (B5)

Status: in progress for B5 (0.16.0). This file is extended by the later B5 features (booking state machine, scheduling gates, cancellation, incidents). Sections for those are added when they are implemented.

## Invoice at confirm
- Confirm (ADR 0008) now also issues **exactly one invoice** in the same transaction as the booking. If either insert fails the whole confirm rolls back. The invoice repeats the accepted quote's subtotal, tax and total (integer pesewas, GHS) and snapshots the terms (quote reference and revision, terms version, contract reference, acceptance times) and the tax labels the founder typed on the quote lines. Nothing is recalculated and no tax rate or tax name is invented. The snapshots state that wording and tax status are pending accountant approval (docs/01, docs/06).
- The reference is `INV-` plus 8 random characters without look-alike glyphs. The unique index catches a collision and the transaction retries (the same bounded loop that retries booking references).
- A repeated confirm returns the same booking **and** the same invoice. A booking confirmed before 0.16.0 has no invoice: its first repeated confirm issues one (the partial unique index keeps it single).
- Database guards (migration 0006): an invoice must equal the accepted quote totals of its booking (`invoice_totals_match_quote`, after the CHECK constraints), at most one `ISSUED` invoice exists per booking (`invoice_booking_issued_key`), and an invoice cannot be voided while a REPORTED or VERIFIED payment exists (`invoice_void_requires_no_live_payments`).
- Corrections are never overwrites (the 0003 immutability trigger stays). The admin voids the invoice with a reason (`POST /api/v1/admin/invoices/:id/void`, `expectedVersion`) and may reissue (`POST /api/v1/admin/bookings/:id/invoice`), which copies the same accepted quote snapshot into a new row and records the reason in its terms snapshot. Void is refused once the booking is SCHEDULED, LIVE or COMPLETED, and a cancelled booking cannot be reissued.

## Payments without a provider
- There is no payment provider, no card data and no money movement. A payment record is a note that a bank or mobile money transfer happened outside the system.
- **Record** (`POST /api/v1/admin/invoices/:id/payments`): an admin reports method BANK or MOMO, provider, reference, amount in pesewas (greater than 0), currency (must equal the invoice currency) and the report time (not in the future beyond 5 minutes of clock skew). The row is REPORTED and never counts towards any status. The reference is normalised (NFKC, whitespace removed, upper-cased) and is unique per method and provider (the B1 partial unique index, which a REJECTED report frees for a corrected re-report). A duplicate, including concurrent ones, is a typed `DUPLICATE_PAYMENT` (409). Reports against a VOID invoice or a CANCELLED booking are refused.
- **Verify** (`POST /api/v1/admin/payments/:id/verify`) is a **separate command and code path**. It needs `confirmClearedFunds: true` (the literal) and `clearanceRef`, the reference text of the evidence that the funds cleared (a statement line or mobile money record id). A screenshot or a report can never verify itself. It records `verified_by`, `verified_at` and `clearance_ref`, uses `expectedVersion`, and cannot be applied twice. The B1 schema has a single `ADMIN` staff role, so separation of duties between recorder and verifier is by command, not by person. A second-person rule can be added when a second admin exists.
- **Reject** (REPORTED to REJECTED) and **reverse** (VERIFIED to REVERSED) both need a reason. Reversal keeps the row and records who and when (`reversed_by`, `reversed_at`). A payment that has a refund or credit cannot be reversed.
- Database state machine (migration 0006, `payment_record_state_machine`): REPORTED to VERIFIED or REJECTED, VERIFIED to REVERSED, nothing else. REJECTED and REVERSED are final. A VERIFIED row never returns to REPORTED and its amount, currency, method, provider, reference, verifier, verification time and evidence are frozen (the 0003 immutability trigger is replaced only to allow the three new columns). Rows are created REPORTED against an ISSUED invoice of the same currency. This closes the B1 known gap "payment_record state can move backwards". Settlement editing after APPROVED/PAID stays a B10 item.

## Refunds and credits
- B1 had no place for them, so migration 0006 adds the additive table `payment_adjustment`: `kind` REFUND or CREDIT, amount greater than 0, reason, optional external reference, recorder, linked to one VERIFIED payment of the same invoice. Rows are append-only (`keryx_reject_mutation`). They record the founder's decision; no money moves in the system.
- A refund or credit can never exceed what was verified: the service checks the lower of the per-payment and per-invoice headroom under the invoice row lock (`REFUND_EXCEEDS_NET`, 409), and a trigger repeats the per-payment check under the same lock. Concurrent refunds serialize.
- Endpoint: `POST /api/v1/admin/invoices/:id/refunds` with `paymentId`, `expectedPaymentVersion`, `kind`, `amountPesewas`, `reason`.

## Derived payment status
- Status is never stored and never accepted from a client. It is computed from VERIFIED payments minus refunds and credits (`billing/pure.derivePaymentStatus`, bigint arithmetic): `UNPAID` (net 0), `PARTIAL` (0 < net < total), `PAID` (net >= total), `REFUNDED` (money was verified and net is 0 after adjustments). `overpaid` and `overpaidByPesewas` flag a surplus. A zero total invoice is PAID. Reported, rejected and reversed payments never count.
- Reads: `GET /api/v1/admin/bookings` (list, derived status per live invoice) and `GET /api/v1/admin/bookings/:id` (lines, every invoice with payments, adjustments and summary).

## Authorization, concurrency and audit
- Every service method re-checks an active, verified ADMIN inside its own transaction before reading data. Routes add the flag check (404 before any read), same-origin check, per-staff rate limit and `private, no-store`.
- Lock order is invoice row first, then payment rows. Decisions use `expectedVersion` on the payment (or invoice).
- Audit rows carry ids, codes, amounts and, for a payment reference, only a 12 character SHA-256 prefix and the last 4 characters masked. Reasons, evidence text, references, provider names and external refund references are stored on their rows but never copied to audit metadata.

## Consequences
- The runtime role needs no new privilege (the existing `GRANT ... ON ALL TABLES` must be re-run after 0006 for `payment_adjustment`).
- The integration suite runs the billing tests on PostgreSQL 17 and 18, including the state machine and refund cap.
