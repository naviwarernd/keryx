# ADR 0011: Portal pages and DTO allowlist (B7)

Status: accepted for B7 (0.18.0). Behind `ENABLE_PILOT_PORTAL`. Live Google sign-in, real Vercel Blob upload and real malware scanning were NOT exercised.

## DTO allowlist
- `src/modules/portal/` exposes only organization-scoped read models. Every query selects named columns and maps them into explicit DTOs. No `SELECT *` reaches a page or route.
- The allowed key sets live in `src/modules/portal/types.ts` (`*_KEYS`) with `FORBIDDEN_PORTAL_KEYS` (internal notes, staff identities, payment evidence references, clearance references, allocation rationale, host share, scan and override details, storage keys, readiness data).
- A unit test holds an inline snapshot of every DTO key path. An integration test seeds sentinel values in internal columns of real rows and asserts they never appear in the JSON.
- Payment status is derived with the B5 function from verified payments minus refunds and credits. Reported, rejected and reversed payments never count as paid.

## Status labels and blockers
- Labels are derived from authoritative states: `Awaiting creative`, `Payment pending`, `Scheduled`, `Live`, `Completed`, `Cancelled`. One extra label, `Confirmed`, covers a confirmed booking with approved creative and a paid invoice that Keryx has not yet scheduled. For CONFIRMED the order is Awaiting creative, then Payment pending, then Confirmed.
- Blockers are listed separately in plain language ("Waiting for payment verification", "Creative approval needed", "Placement temporarily unavailable"). They come from the B5 `computeBlockers` gate, so they match what staff see. Incidents show only as a neutral "Temporarily paused" or "Under review", never the private cause.
- The timeline uses real recorded timestamps only. A milestone with no timestamp is not shown. The Delivery tab says "Delivery reports will appear here once available" (B9 is not built). No zero or invented metric is shown.

## Multi-organization decision
- A user may hold several active memberships. `GET /api/v1/portal/bookings?organization=<id>` and `/portal?organization=<id>` select one, validated server-side against the caller's own memberships by `requireMember`. A client id that is not an own membership is denied.
- With several memberships and no choice, the response is `selectionRequired` with the organization list and no booking data, and the page shows an organization chooser. One membership needs no choice.
- Detail and renewal routes take the organization from the booking owner and require the caller to be a member of it. A foreign or missing booking answers 404 identically. Staff are not portal members unless they also have a membership. There is no impersonation.

## Renewal lead model
- `POST /api/v1/portal/bookings/:id/renewal`: ADVERTISER_ADMIN only (viewer 403), booking LIVE or COMPLETED (otherwise 422), `Idempotency-Key` required, rate limit 5 per 15 minutes per member.
- It creates a lead, never a booking, hold or commitment. The request passes through `parseLeadPayload` and `toLeadValues`, so normalisation matches public leads. Name, organization, email, area and placement come from the server, not the client. Body keys: `privacyAcknowledged` (required), `privacyVersion`, `brief`, `preferredStart`, `preferredEndExclusive`.
- Migration 0010 adds `lead.source` (`portal_renewal`) and `lead.source_booking_id` (FK RESTRICT to booking). A check requires the pair to be set together with the allowed value, and the immutability trigger now covers both columns.
- An unfinished renewal lead (NEW, CONTACTED, QUALIFIED) for the booking is returned instead of creating another, under a per-booking advisory lock. Concurrent requests with different keys make one lead.
- The owner notification is the existing `LEAD_CREATED` outbox event with reference and type only, no brief. No applicant acknowledgement is sent. No Turnstile (authenticated member), rate limits instead.

## Creative versions and rejection reason
- No new column. The staff-typed rejection reason is shown only on REJECTED versions, and the admin review form label now says the advertiser sees it. Approval clearance references stay internal.

## Upload flow
- The client component allows JPEG and PNG, pre-checks type and size (10 MB), and the server enforces both again. States: disabled ("Uploads are not enabled yet.") when no storage runtime exists, pending, success, rejected, error. Viewers see a read-only state.
- Flow: request an upload token, `PUT` the bytes directly to storage with that token, call complete. Completion inspects the file and scans it (ADR 0010). The new version appears as IN_REVIEW, then APPROVED or REJECTED after staff review.
- With the test adapter the `PUT` goes to the test-only route `/api/v1/portal/assets/:id/test-upload`. With real storage the token contract would point the browser at the store's client-upload endpoint. **No Vercel Blob adapter exists** (ADR 0010), so the real path is unverified.
- Previews and downloads use only `GET /api/v1/portal/assets/:id` (VERIFIED, owning organization, no-store, no shared links).

## Pages
- `/portal` and `/portal/bookings/[id]` require the flag (404 otherwise), a member on every request, `no-store` and `noindex`. They are not in the sitemap or public navigation. Tabs Overview, Creative, Delivery, Invoice are links using `?tab=`, server rendered, with `aria-current` and plain keyboard support. There is no payment button.
- `loading.tsx` sits beside the list page only. A `loading.tsx` above a page makes `notFound()` stream as HTTP 200, so the detail page has none and returns a real 404.

## Tests and limits
- Unit, real-Postgres integration (PostgreSQL 17 and 18) and Playwright with axe, keyboard, overflow and synthetic screenshots.
- The "Uploads are not enabled yet" state is covered by a Vitest server-render test, not Playwright, because no e2e app runs with storage off.
- Unverified: live Google sign-in, real Vercel Blob upload and adapter, real malware scanning.
