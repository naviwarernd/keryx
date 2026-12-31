# ADR 0013: Host statements, agreements and renewal quotes (B10)

Status: accepted for B10 (0.20.0). Behind `ENABLE_PILOT_PORTAL`. Tested with synthetic fixtures only. **Software does not approve any host share.** The founder enters the share from a signed agreement. Real agreements, tax amounts and receipts still need founder or accountant validation.

## Schema (migration 0012, additive)
- `host_agreement`: append-only versions per site. `share_bps` 0..10000 (integer, no default anywhere in code), `effective_from`, `effective_to` (Africa/Accra dates, end exclusive, null is open ended), agreement reference and signed-on as free text, `signed_confirmed` (explicit checkbox), allocation method text. A change is a new version.
- `settlement` gains `host_agreement_id`, `supersedes_id`, `input_hash`, `calculator_version`, `snapshot` (required once the row is not DRAFT).
- `settlement_payout`: append-only, one per settlement. Stores method (BANK or MOMO), external reference, paid-on date, amount and an optional partial reason.
- Trigger `keryx_settlement_guard`: an APPROVED row only moves to PAID (status, manual paid ref, paid at, updated at, version); PAID rows are frozen; non-DRAFT rows cannot be deleted. This closes the B1 gap.

## Agreement choice
For a month, the newest version that covers the whole month is used. If none covers it but one overlaps, the result is `AGREEMENT_NOT_EFFECTIVE`. With none, `AGREEMENT_MISSING`. An unsigned version gives `AGREEMENT_UNSIGNED`. All are blockers.

## Attribution rule
Screen statements only. WALL placements are excluded (wall owner arrangements are out of scope). A payment counts only when VERIFIED, attributed by its verified date (Accra), so a booking spanning months is allocated by when cleared cash arrived, not by accrual. Refunds and credits (`payment_adjustment`) reduce the period in which they were recorded. Cash is split across booking lines by line amount (the transparent quote allocation) with floor division for receipts and ceiling division for refunds and credits. Attributable media is media minus discount; tax and production come from the founder-entered quote snapshot and are never recomputed. REPORTED payments are warnings, REJECTED and REVERSED are exclusions.

## Rounding
Receipt divisions floor and refund or credit divisions ceil to whole pesewas, so rounding never favours the host (calculator version b10-2). Share = floor(share base x share_bps / 10000). Money is bigint inside the calculator and a decimal string at the edges.

## Negative net and blockers
A negative net, an invoice total that differs from the lines, a void invoice with receipts and a refund above its payment are blockers ("needs manual review"). A blocked calculation never creates or changes a row; the blockers are returned. The incident table has no `dispute` type, so that approval check is skipped.

## Input hash and approval
The calculator output has a SHA-256 input hash over agreement, payments, adjustments and lines. Approval takes the settlement row lock, checks `expectedVersion`, recomputes inside the lock and requires the fresh hash to equal both the stored hash and the caller's `expectedInputHash`. It is refused until the period has ended. Concurrent approvals yield one winner. Approve and payout accept `Idempotency-Key`.

## Payout and revisions
PAID is a manual record of a transfer made outside the system; nothing is sent from Keryx and hosts get no email or login. The amount equals the approved amount, or is lower with a documented reason. The full reference lives only in `settlement_payout`; audit and DTOs carry the last 4 characters. A correction is a new revision (supersedes_id) created from the latest APPROVED or PAID revision. A revision is paid net of payouts already recorded against earlier revisions of the same site and month: the page, downloads and API show the amount due, the amount previously paid and the net remaining, and `recordPayout` caps the amount at the net remaining, so a manual payout cannot double-pay. If the net remaining is zero or negative (a zero share, or an earlier overpayment) no payout is recorded: the statement stays APPROVED as its final state, with a message, and an overpayment is settled with the host by hand.

Decisions kept as is: REPORTED payments warn but do not block approval, because a payment verified later falls into a later month and is never missed. The payout cap and the rule that PAID needs a payout row are enforced in the service only. A database trigger would need a cross-revision net calculation and is deferred; the settlement guard trigger and the append-only payout table already stop edits after the fact, and only staff with the service path can write. Unique site + period + revision.

## Report reconciliation
The snapshot lists, per included booking, whether a published B9 report or an admin exception exists. It is read only and never enters the arithmetic.

## Downloads
Self-contained escaped HTML and CSV (formula-injection safe) from a staff-only route: `private, no-store`, `nosniff`, `attachment`, CSP sandbox, and the text "Prepared manually; no transfer is made by this system."

## Renewals
A quote has no previous-booking column. A renewal quote references the B7 renewal lead through `quote.lead_id`, and the lead's `source_booking_id` is the previous booking. "Start renewal quote" (`startRenewalQuote`) creates one empty DRAFT quote through the B4 service for the previous booking's organization: no lines, no prices, no hold, no booking. A second call returns the existing quote. No self-service renewal and no automatic rebooking.

## UI
`/admin/settlements`, `/new`, `/[id]` and `/admin/settlements/agreements/[siteId]`, plus renewal sections on the lead and booking pages. All answer 404 with the flag off, are noindex and no-store.
