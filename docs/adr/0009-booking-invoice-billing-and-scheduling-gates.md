# ADR 0009: Booking, invoice and billing (B5)

Status: accepted for B5 (0.16.0). Part 1 covers invoices, payments, refunds and credits. Part 2 covers the booking lifecycle, gates, cancellation and incidents. Part 3 covers the admin UI.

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

# Part 2: booking lifecycle, gates, cancellation and incidents (migration 0007)

## State machine
- `CONFIRMED -> SCHEDULED -> LIVE -> COMPLETED`, and `CANCELLED` from CONFIRMED, SCHEDULED or LIVE. COMPLETED and CANCELLED are final. The table lives in `bookings/pure.ts` and the database repeats it (`booking_state_machine`, migration 0007) together with the record each move needs: a `booking_schedule` row before SCHEDULED, a `booking_activation` row before LIVE, a `booking_cancellation` row before CANCELLED.
- `POST /api/v1/admin/bookings/:id/transition` takes `{ target, expectedVersion }` plus the target fields, and an optional `Idempotency-Key` (replay returns the first response with `Idempotent-Replay: true`; the same key with a different body is `IDEMPOTENCY_CONFLICT`). `POST .../cancel` is the same code path with its own schema. A stale version is 409, an illegal move is `INVALID_TRANSITION` (422), and a move that is legal but blocked is `TRANSITION_BLOCKED` (409) with `error.fields` holding one entry per blocker code. A rejected command writes nothing (the booking row is locked, version and state are checked, blockers are computed, and only then is anything written).
- Blockers are computed from current data at read time inside the booking lock (`computeBlockers`), so they are never stored and cannot go stale. `GET /api/v1/admin/bookings/:id/operations` returns the allowed next moves with their blocker lists, the gates, the records, the incidents and the derived `blocked` flag for the UI.

## Scheduling gates (to SCHEDULED, and re-checked for LIVE)
1. **Payment**: the single ISSUED invoice is PAID by VERIFIED payments minus adjustments (derived status). A missing invoice (`INVOICE_MISSING`), a VOID invoice (`INVOICE_VOID`), PARTIAL, UNPAID and REFUNDED are all "not paid" (`PAYMENT_NOT_PAID`). REPORTED, REJECTED and REVERSED payments never count. The invoice row is locked during the move so a concurrent reversal waits. Lock order: booking, then invoice. A payment reversed after scheduling shows as a blocker for LIVE.
2. **Creative**: port `creativeApprovedForBooking` (`bookings/ports.ts`).
3. **Eligibility**: `isPlacementEligibleForCommitments` for every placement of the booking, at the moment of the move. An approval that expired or was revoked blocks (`PLACEMENT_NOT_ELIGIBLE`).
4. **No open incident** on any of its placements (`OPEN_INCIDENT`).
5. **Schedule readiness** (SCHEDULED only): an admin records the agreed operating window, an optional loop description and a device or playlist reference as free text. Decision: a small additive table `booking_schedule` (one row per booking, edited under the booking version) rather than booking columns, because the B1 booking row is immutable except for status and cancellation fields and the CMS (B8) will replace this table. No CMS integration.

## Ports and manual records (B6 creative, B9 report and evidence)
- The creative module does not exist until B6. The port reports "creative module not yet available" and **blocks** by default. The least risky bridge is an explicit admin command, `POST .../creative-approval`, that records "creative approved (manual record)" with a mandatory reason in the append-only table `booking_gate_record` and an audit event. It is never silent: the operations view shows `source: MANUAL_RECORD`. When B6 ships, flip `CREATIVE_MODULE_AVAILABLE`, make the port read the real approval, and the manual record is refused so it cannot bypass the real gate. Existing records stay as history.
- Completion has the same shape: `reportEvidenceForBooking` blocks until B9, and `POST .../report-exception` records an audited exception with a reason (`gate = REPORT_EVIDENCE`, `kind = EXCEPTION`). Records are append-only; the latest counts; there is no revoke in this release (a wrong record is superseded by cancelling or by B6 and B9 replacing the ports).
- Audit events say which gate, who and that a reason exists, never the reason text.

## Activation and completion
- LIVE is never automatic and never from a date. The admin sends `target: LIVE` with `activatedAt` (actual time, not in the future beyond 5 minutes) and an `evidenceNote`. The activation must fall on a date inside the contracted half open range (Africa/Accra), and today must also be inside it. The activation row records who confirmed, the actual time and the note. The same payment, creative, eligibility and incident checks run again.
- COMPLETED needs the end date passed (Africa/Accra date is on or after the exclusive end date) and the report gate (port or exception). It does not look at payment or creative.

## Cancellation and range splitting
- Cancel needs a reason and a financial handling choice: `NO_REFUND_DUE` (no amount), `REFUND_REQUIRED` or `CREDIT` (amount in pesewas, above 0 and at most the verified net held on the ISSUED invoice). It is a recorded decision in `booking_cancellation`; money moves only through `payment_adjustment` (recorded separately by the existing refund command).
- The reservation module owns release (`releaseFutureCommitments` in `reservations/repo.ts`). The release date is **tomorrow** (Africa/Accra), because today is in progress. COMMITTED ranges entirely before it stay COMMITTED; ranges entirely on or after it become RELEASED; a range that straddles it is shrunk in place to end at the release date and a RELEASED history row is inserted for the remainder (`splitCommittedRange`, pure, unit tested). Nothing is deleted. Units are locked first in hold order, then the rows, so a cancel cannot deadlock with a hold. The exclusion constraint only covers HELD and COMMITTED, so released dates can be held by another quote at once, and elapsed dates cannot.
- The counts (released, kept, split) go to the cancellation row and the audit event.

- **Cancel locks the issued invoice unconditionally** (booking lock first, then invoice lock, the same order as everywhere else). A payment report that races a cancellation now serializes with it: it either lands before the cancel, or sees CANCELLED and is refused with `INVALID_TRANSITION`.
- **`NO_REFUND_DUE` while verified net funds are held is refused** unless the request carries `retainFundsAcknowledged: true` (a checkbox on the booking page). The audit event then records `retainedNetPesewas` and `retainAcknowledged`. With no verified net held, no acknowledgement is needed. The check uses the net read under the invoice lock. Verifying a payment is refused once the booking is cancelled (reject stays allowed), so funds cannot arrive on a cancelled booking after the guard has run.
- **Accepted limitation: the cancellation decision is not linked to an adjustment.** `REFUND_REQUIRED` and `CREDIT` store an amount in `booking_cancellation` but create no `payment_adjustment`. The admin records the refund or credit separately and nothing compares the two. Manual follow-up is the process for the pilot, and no money moves in Keryx.
- **Accepted limitation: payment changes after SCHEDULED or LIVE are not flagged on the booking view.** A reversal or refund on a scheduled or live booking blocks the next forward move (the blockers are recomputed at transition time) but does not change status or show a flag. Revisit with the payment provider work.
- **Accepted limitation: no maker-checker on verify.** The admin who reported a payment may verify it. Scope asks only for a separate command, which exists. Add a different-actor rule before real money flows.

## Incidents
- `POST /api/v1/admin/placements/:id/incidents` opens (cause, optional affected interval, optional response), `GET` lists, `POST /api/v1/admin/incidents/:id/resolve` resolves (response required, optional make-good decision NONE, MAKEGOOD or CREDIT; `resolved_by` is new in 0007). A RESOLVED incident is final and incidents are never deleted (database triggers).
- Blocking: an OPEN incident on a placement blocks new holds, the confirm of an existing hold, and new SCHEDULED and LIVE moves of bookings on it. It is a separate check next to the readiness gate (`inventory/incident-guard.ts`), not part of `isPlacementEligibleForCommitments`, because that function also decides whether a placement may be quoted and listed, and an incident is a temporary operating condition. Committing writers take a shared per-placement advisory transaction lock before counting and open or resolve takes the exclusive one, so a hold cannot slip past an incident being opened. Advisory locks do not interact with the row locks the capacity editor takes, so there is no lock-order cycle.
- A LIVE booking with an OPEN incident on one of its placements reads as `blocked: true`. This is derived by query (list and operations view), never a stored status. Incidents on a placement affect every booking on it regardless of the affected interval; the interval is informational in this release.
- Approval expiry and revocation already block through the eligibility function; tests cover expiry at scheduling and at activation.

## Consequences (part 2)
- Migration 0007 is additive: four tables, `incident.resolved_by`, and triggers (`booking_state_machine`, append-only guards, `booking_schedule_immutable`, `incident_no_delete`, `incident_resolved_final`). The B1 test that moved a booking through statuses with raw SQL now inserts the records the database requires. Re-run the GRANT in docs/05 after applying it.
- Left for later: the manual-record revoke, if the founder wants one.

# Part 3: admin UI (0.16.0)

## Pages and actions
- `/admin/bookings` (list with state filter, derived payment status, awaiting-verification count, open-incident flag and the blocker count of the next step), `/admin/bookings/[id]` and `/admin/incidents` (list, state filter, resolve). The quote page links to its booking. Opening an incident happens on the booking page (a placement of that booking), so there is no free-form placement id field.
- The booking page shows the next-step panel with every blocker as a list item (the same `blockersFor` the transition uses, so the page and the command cannot disagree), gates and schedule readiness, the invoice with payments, record, verify, reject, reverse, refund or credit and void forms, booked lines, incidents, the cancellation form and record, and a PII-free audit timeline (booking, invoice and payment events).
- Verification needs a checked confirmation box and a cleared-funds evidence reference. Scheduling and completion buttons appear only when there are no blockers; activation shows its time and evidence note form only then. Cancellation always shows its financial handling choice.
- Server actions call the same services as the routes. `requirePortalFlag` runs first (404 and no data read with the flag off), the service re-checks the staff row, and failures redirect with an allowlisted error code. Payment references, notes and reasons never appear in a URL. Pages are `force-dynamic` with noindex metadata.
- Nav entries "Bookings" and "Incidents" appear only with the flag on.

## Operations counters
- The overview shows two real counts when the flag is on: payments awaiting verification (REPORTED) and open incidents. Holds due and approvals expiring are deferred: they are not counted yet.

## Verification
- Playwright (flag-on app, port 3102) covers the full flow, duplicate payment and void, cancellation and re-hold, axe, a keyboard path and overflow at 320, 360, 768 and 1440. The flag-off project checks the pages and every route return 404 or sign-in without content. Screenshots (synthetic fixtures) are `docs/screenshots/admin-booking*`, `admin-bookings-*` and `admin-incidents-*`.
