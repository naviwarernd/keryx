# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.21.0] - 2027-01-01

Release B, task B11 (full pilot E2E and security QA). Behind `ENABLE_PILOT_PORTAL`. Synthetic fixtures and test adapters only. **Release B exists, is gated and has not been verified against Neon, real Google sign-in, a real object store, a real scanner or real hardware.** Staging and founder sign-off are pending. B8 and B12 remain open. No dependency change.

### Added
- Full pilot journey in Playwright on a dedicated app (port 3105, project `chromium-pilot`): enquiry to renewal and host statement, negative paths (competing quote, expired hold, expired approval, open incident, payment reversal, rejected creative), cross-organization parity, viewer denial, cache and noindex checks. Screenshots `docs/screenshots/journey-*`.
- Authorization matrix over every Release B route, page and server action with a coverage test that fails when a route has no registry entry (`tests/helpers/route-enumerator.ts`, `release-b-registry.ts`), tenant isolation sweep, DTO allowlist drift test, file security regression, output escaping, idempotency replay, rate limit, cookie flag, error shape and log and audit PII suites, and an extended client bundle leak scan.
- Larger-scale real PostgreSQL concurrency suite and `pnpm test:stability` (repeat integration files, report flakes).
- `pnpm db:rehearse` covers the upgrade from the v0.11.0 schema through all migrations with synthetic Release A and B rows preserved, and reports the dump and restore step as NOT VERIFIED when `pg_dump` is missing.
- Optional `PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF` and `CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF` (default false; recommended true in production once a second ADMIN exists).
- Docs: `docs/release-b-security-qa.md` (37-row known-gap triage), `docs/release-b-retention.md`, `docs/release-b-verification.md`, ADR `docs/adr/0014`, preview runbook section 13.

### Changed
- Upload completion is single-use per asset: a second completion is refused (422) and the test adapter refuses a second write to a key.
- A renewal request while one is open returns a typed `RENEWAL_ALREADY_OPEN` (409) instead of a misleading success, and the renewal form errors use `aria-describedby`.
- A cancelled booking shows a refund reminder until recorded refunds or credits equal the declared amount (a reminder, not a blocker).
- Approving a host statement with REPORTED payments needs an explicit acknowledgement.
- Preview now requires `RATE_LIMIT_HMAC_SECRET` (different from `BETTER_AUTH_SECRET`) when `ENABLE_PILOT_PORTAL=true`. Before, portal and admin write rate limits were silently off without it.
- The test-adapter upload routes return the standard error envelope on a database error.
- The scratch-database pool in integration tests has an `error` listener (see the `57P01` note below).

### Verification (2027-01-01, Node 24.24.0)
lint and typecheck clean; 624 unit tests; 845 integration tests on PostgreSQL 18 and 845 on PostgreSQL 17 (all passed); build succeeds; full Playwright run 237 passed, 50 skipped (screenshot specs), 0 failed; `pnpm security:audit` no known vulnerabilities; `pnpm security:secrets` clean (613 files); `pnpm db:generate` no drift; `pnpm db:rehearse` 4 OK and dump and restore NOT VERIFIED; stability 5 of 5 clean runs of two files. Details: `docs/release-b-verification.md`.

### Known gaps
- `57P01` seen once at the `billing-routes.test.ts` teardown on PostgreSQL 18 did not reproduce in about 25 isolated runs and every full run. A listener was added; the cause is unconfirmed.
- Not verified: Neon and `btree_gist` on Neon, real Google sign-in, server action CSRF in process, `pg_dump` and `pg_restore`, Node 22, CI.
- Not built: real Vercel Blob adapter (the `vercel-blob` mode answers 503), real malware scanner, cron scheduling (no `vercel.json`), cleanup job for `rate_limit_window` and idempotency rows, payout cap database constraint, refund record linking beyond the reminder.
- Better Auth login CSRF with a foreign Origin and no cookie is accepted (provider default, Low).
- Retention periods are proposals awaiting founder and legal approval.
- B8 (CMS and hardware validation) and B12 (field acceptance and production rollout), legal, tax and insurance approvals are outstanding. The portal flag stays rejected in production.

## [0.20.0] - 2026-12-31

Release B, task B10 (host statements and renewal quotes). Behind `ENABLE_PILOT_PORTAL`. Synthetic fixtures only. The software approves no host share: the founder must enter the share from a signed agreement. Tax and production exclusion relies on founder-entered quote snapshots. Statements are prepared manually and nothing is transferred.

### Added
- `src/modules/settlements/`: host agreement versions (no default share), a pure statement calculator (verified screen receipts by verified date, net of refunds and credits, floor rounding, blockers), draft, approve with input hash, manual payout record, correction revisions, report reconciliation, HTML and CSV downloads.
- `src/modules/renewals/`: staff view of renewal leads and "Start renewal quote", which creates one empty DRAFT quote with no price copy and no hold.
- Migration `0012`: `host_agreement`, `settlement_payout`, settlement snapshot columns and a freeze trigger for approved and paid statements.
- Admin: `/admin/settlements`, `/new`, `/[id]`, host agreements page, renewal sections on leads and bookings, a Settlements nav entry under the flag. API under `/api/v1/admin/settlements`, `/sites/:id/agreements` and `/leads/:id/renewal-quote`.
- `docs/adr/0013`, Playwright coverage with axe, keyboard and overflow checks, screenshots `docs/screenshots/settlements-*`.
- Not done: no host portal, no payouts or transfers, no emails to hosts, no wall owner statements.

### Fixed
- B10 review follow-up: a correction revision of a paid statement now shows the amount previously paid and the net remaining, and the manual payout is capped at the net remaining so it cannot double-pay.
- B10 deductions (refunds and credits) now round up, so rounding never favours the host. Calculator version is `b10-2`.
- B10 a statement with nothing left to pay stays APPROVED as its final state, with a clear message instead of a dead end.

## [0.19.0] - 2026-12-31

Release B, task B9 (delivery evidence, screen log import, reports) and the B8 documents. Behind `ENABLE_PILOT_PORTAL`. Synthetic fixtures only: no authorized real log sample exists and no CMS is chosen, so B8 and B12 stay open.

### Added
- `src/modules/delivery/`: wall evidence with review, validated CSV and JSON screen log import (dry run, then apply with a preview token; dedupe, reject reason codes, declared coverage), device and creative mappings, a pure metrics calculator with KNOWN, PARTIAL and UNAVAILABLE statuses, draft and immutable published reports.
- Migration `0011`: `ingestion_batch`, `delivery_coverage`, `delivery_device_map`, `delivery_creative_map`, `evidence.rejection_reason` and `rights_ack_at`, with append-only and final-state triggers.
- Admin: `/admin/delivery`, a Delivery section on `/admin/bookings/[id]`, and a Delivery nav entry under the flag. Portal: published reports and HTML or CSV downloads on the Delivery tab.
- `docs/pilot/` templates, `docs/adr/0012`, synthetic fixture `tests/fixtures/synthetic-screen-log.csv`, Playwright coverage and screenshots `docs/screenshots/delivery-*`.

### Changed
- B5 report gate: LIVE to COMPLETED passes with a PUBLISHED report that spans the contract and states at least one figure, or the audited exception.
- Report uptime is never KNOWN (at most PARTIAL, UNAVAILABLE when the logs hold no completed plays); zero recorded incidents is PARTIAL "none recorded". The uptime basis states that declared coverage is not evidence the screen was on. The portal counts distinct imported files and gap intervals, so a re-import is not shown as a second import.
- The import preview token includes the active device and creative mapping state, so a rerun after a mapping fix imports the newly matchable rows.
- Portal report `sourceCoverage` no longer carries vendor system names or file hashes.
- Report basis text shows coverage percentages with two decimals instead of rounding a small ratio to 0%.

### Fixed
- B5 report gate: a stored report snapshot with a malformed shape (null, missing keys, wrong types, unknown statuses) is treated as stating no figure, so the gate stays closed instead of throwing. The read lives in the pure `snapshotStatesFigure` and is covered by unit tests and by integration tests that call `hasPublishedReport` on real PostgreSQL.

## [0.18.0] - 2026-12-31

Release B, task B7 (portal pages). Behind `ENABLE_PILOT_PORTAL`. Live Google sign-in, real Vercel Blob upload and real malware scanning were not exercised.

### Added
- `src/modules/portal/`: organization-scoped read models with an explicit DTO allowlist, derived status labels, plain-language blockers and a timeline from real timestamps.
- API: `GET /api/v1/portal/bookings`, `GET /api/v1/portal/bookings/:id` and `POST /api/v1/portal/bookings/:id/renewal` (ADVERTISER_ADMIN, LIVE or COMPLETED, idempotent, rate limited).
- Pages `/portal` and `/portal/bookings/[id]` with Overview, Creative, Delivery and Invoice tabs, organization chooser for multi-membership users, upload component and renewal form.
- Migration `0010_release_b_portal_renewal`: `lead.source` and `lead.source_booking_id`.
- Playwright coverage, axe, keyboard, overflow checks and synthetic screenshots `docs/screenshots/portal-*`. `docs/adr/0011`.

### Changed
- The admin creative review reason label states that the advertiser sees a rejection reason.

## [0.17.1] - 2026-12-31

Review fixes for B6 (creative secure storage).

### Fixed
- Upload assets are bound to the booking and line requested at token time (migration `0009_release_b_creative_binding`). Completing under another booking or line answers 404.
- An unrecognised or disallowed `CREATIVE_STORAGE_MODE` no longer re-enables the deprecated manual creative override. It reads as `invalid`: uploads disabled, B5 gate needs real approvals.
- Staff creative download is rate limited (existing `admin_export` rule).

### Documented
- `vercel-blob` mode blocks scheduling until the adapter exists. Quarantined-with-version purge, inert `expires_at`, token overwrite, remote I/O in transactions and override separation of duties are accepted follow-ups (ADR 0010).

## [0.17.0] - 2026-12-31

Release B, task B6 (creative secure storage). Behind `ENABLE_PILOT_PORTAL` and `CREATIVE_STORAGE_MODE` (default `off`). Real Vercel Blob and real malware scanning were not exercised.

### Added
- `src/modules/creatives/`: `PrivateMediaStore` and `MalwareScanner` ports with test adapters (development and test only), JPEG and PNG inspection (magic bytes, real dimensions, SHA-256), scoped short-lived upload tokens, quarantine and scan gate with audited admin override, immutable versions, review with rights and clearance, supersede on approve, verified-only downloads, bounded purge and `GET /api/cron/purge-creatives` (migration `0008_release_b_creative_storage`).
- Portal API: upload token, completion and asset download. Admin API: list, review, scan override, download and purge.
- Staff page `/admin/creatives` and creative status on the booking page. Playwright specs, axe, keyboard, overflow and synthetic screenshots.
- Env: `CREATIVE_STORAGE_MODE`, `CREATIVE_ALLOW_MP4` (true is rejected), `CREATIVE_QUARANTINE_RETENTION_DAYS` (default 14, awaiting founder approval), `CREATIVE_UPLOAD_TOKEN_TTL_SECONDS`.
- `docs/adr/0010`.

### Changed
- The B5 creative gate now needs an APPROVED version on a VERIFIED asset for every line. The manual creative record is deprecated and refused when `CREATIVE_STORAGE_MODE` is not `off`.

### Known gaps
- No Vercel Blob adapter (`@vercel/blob` not installed, API not verified); `vercel-blob` mode answers 503 `STORAGE_DISABLED`.
- No real scanner. MP4 is refused. No portal pages (B7).
- Quarantined assets that have a version are never purged. `creative_version.expires_at` is not set.

## [0.16.0] - 2026-12-31

Release B, task B5 (booking and invoice admin). Behind `ENABLE_PILOT_PORTAL` (development, test and preview only). No payment provider, no money movement, no creatives, reports or portal pages yet.

### Added
- Billing: one invoice issued in the same transaction as the booking at confirm, payments reported then verified by a separate admin command with cleared-funds evidence, rejection and reversal, refunds and credits, invoice void and reissue, and a derived payment status (migration `0006_release_b_billing`, which also enforces the `payment_record` state machine in the database).
- Booking lifecycle: state machine, scheduling gates with blocker lists, creative and report ports that block by default with audited manual records, schedule readiness, explicit activation, completion after the end date, cancellation with range splitting, and incidents that block new commitments (migration `0007_release_b_booking_ops`).
- Staff pages `/admin/bookings`, `/admin/bookings/[id]` and `/admin/incidents` with server actions, and an Operations section on the overview with two real counters (payments awaiting verification, open incidents). "Bookings" and "Incidents" nav entries only with the flag on.
- Playwright specs for the full flow, axe, keyboard and overflow, a flag-off check for every page and route, and synthetic screenshots under `docs/screenshots/`.
- `docs/adr/0009`.

### Changed
- Cancellation locks the issued invoice unconditionally, so it serializes with a concurrent payment report. Cancelling with `NO_REFUND_DUE` while verified funds are held now needs `retainFundsAcknowledged: true` (checkbox on the booking page) and the audit event records the retained net. Verifying a reported payment on a cancelled booking is refused; rejecting it is still allowed.
- The quote page links to its booking and describes the invoice that confirm now issues.

### Known gaps
- Operations counters for holds due and approvals expiring are deferred.
- Separation of duties between recording and verifying is by command and explicit confirmation, not by a second person (one ADMIN role exists).
- Settlement editing after APPROVED or PAID stays open until B10.

## [0.15.0] - 2026-12-31

Release B, task B4 (quote and reservation engine). Behind `ENABLE_PILOT_PORTAL` (development, test and preview only). No invoices, payments, creatives or portal pages yet.

### Added
- Migration `0005_release_b_quotes`: quote hold duration, sent, closed and acceptance columns, one-successor index, closed check, trigger `quote_state_machine` (state machine at database level, final statuses can never become ACCEPTED, terms frozen after DRAFT) and `quote_line_draft_only`.
- `src/modules/quotes` (versioned quotes with explicit pesewa pricing, conditional detection, lead and organization links, amendments, availability) and `src/modules/reservations` (atomic hold, release, expiry, confirm with written acceptance, idempotency, bounded retries).
- API: quotes (list, create, show, patch, send, amend, link), hold, release, confirm, expire-due, `GET /api/v1/admin/availability` (indicative) and `GET /api/cron/expire-holds` (404 unless `CRON_SECRET`, bearer, bounded, counts only).
- Staff pages `/admin/quotes`, `/admin/quotes/new`, `/admin/quotes/[id]` with server actions, conflict messages, expiry display, booking reference and audit timeline. "Quotes" nav entry only with the flag on.
- Tests: pricing, dates, state machine, conditional, expiry and hashing units; real PostgreSQL 17 and 18 concurrency tests (wall overlap, 8 sellable units with 9 holds, multi-line rollback, adjacency, expiry, replay, concurrent confirm); route, authorization and flag-off tests; Playwright flow, conflict, conditional, axe, keyboard, overflow and flag-off specs. Screenshots in `docs/screenshots/admin-quote*` (synthetic).
- `docs/adr/0008`.

### Changed
- `quoteDetail` is exported for reuse; `expireDueQuotes` also expires lapsed holds.
- Confirm repeats compare every acceptance field, and hold and confirm re-check line end dates and the organization status (see Fixed).

### Fixed
- The expiry sweep now runs inside the same bounded retry on deadlock and serialization errors as hold and confirm, including on read paths.
- The sweep locks quotes, then units in hold order (placement, unit key, id), then reservation rows, and its row expiry uses `SKIP LOCKED`, so it cannot deadlock with a hold. Concurrency test added.
- A repeated confirm with a different acceptance time, reference, terms version or note is refused with a typed error; an identical repeat still returns the existing booking.
- Confirm re-checks that the organization is ACTIVE and fails closed without touching the hold.
- Hold and confirm refuse lines whose end date has passed (Africa/Accra, end exclusive) with a typed validation error. Lines that started but have not ended can still be confirmed while the hold is live (ADR 0008).

## [0.14.0] - 2026-12-23

Release B, task B3 (readiness and capacity editor). Behind `ENABLE_PILOT_PORTAL` (development, test and preview only). Reservations, quotes and bookings are not built yet.

### Added
- Staff pages `/admin/inventory` (placements with units or eligible for them, unit counts, honest empty state, expiring-approval notice) and `/admin/inventory/[placementId]` (capacity editor with explicit counts and dates and no defaults, per-unit state, blocked state listing missing readiness items with links to the site). The "Inventory" nav entry appears only when the flag is on. The 8 paid, 2 host and 100 second loop example is labelled illustrative help text.
- Server actions for set capacity and per-unit update, and API routes `GET /api/v1/admin/inventory`, `POST /api/v1/admin/placements/[id]/units`, `PATCH /api/v1/admin/units/[id]`. All return 404 with the flag off before any data is read, are `private, no-store`, require an active verified staff member, check origin on mutations and use the admin rate limit.
- Integration tests: flag-off 404s with no side effects for the new and the organizations pages, actions and routes; route authorization for anonymous, non-staff, member-not-staff, inactive and revoked staff.
- Playwright specs for empty, blocked, wall and screen creation, expiring notice, refused shrink against a seeded reservation, API round trip, axe, keyboard path and no overflow at 320, 360, 768 and 1440, plus flag-off checks. Screenshots in `docs/screenshots/inventory-*` (synthetic data).

## [0.13.0] - 2026-12-22

Release B, task B2 (invite-only portal access). Everything is behind `ENABLE_PILOT_PORTAL` (allowed in development, test and preview, rejected in production). Live Google sign-in has not been verified; end-to-end tests seed sessions with the `APP_ENV=test` helper.

### Added (pages and tests)
- Staff pages `/admin/organizations` (list, create) and `/admin/organizations/[id]` (members, invitations, invite form, revoke actions). The invite form shows the one-time acceptance link once, for manual delivery. The nav entry appears only when the flag is on.
- Portal pages `/portal` (organization name, role, honest empty state) and `/portal/accept` (reads `#token=` from the URL fragment, removes it from the address bar, POSTs it in the body when the invitee confirms). The portal hides the public header and footer, is noindex and no-store.
- Playwright specs: invitation lifecycle, mismatched and unverified users, revoked invitation and member, staff is not a member and a member is not staff, flag-off 404s, axe, keyboard path, no overflow at 320, 360, 768 and 1440. Screenshots in `docs/screenshots/` (`admin-organization*`, `portal-*`), synthetic data only.

### Backend (from the earlier B2 commit)

### Added
- `src/modules/organizations`: organizations, single-use invitations (32-byte token, SHA-256 digest only, 72 hour expiry, shown once, no email), acceptance with verified email match, membership revocation with conditional session deletion, all audited without PII or tokens.
- Member policy and loader in `src/modules/identity/membership-*.ts` (separate from staff access), with a pure capability helper (VIEWER read only, ADMIN may upload and renew) and organization-scoped query helpers.
- Routes: `/api/v1/admin/organizations` (list, create), `/[id]` (show), `/[id]/invite`, `/[id]/invitations/[invId]/revoke`, `/[id]/members/[userId]/revoke`, and `POST /api/v1/portal/invitations/accept` (token in the body).
- `/portal` is disallowed in `robots.txt`, noindex, `private, no-store`; `/portal/accept` sends `Referrer-Policy: no-referrer`.
- `docs/adr/0007`, unit tests and real-PostgreSQL integration tests (`tests/integration/portal-*.test.ts`).

### Changed
- `ENABLE_PILOT_PORTAL=true` is accepted when `APP_ENV` is development, test or preview; production still rejects it. `isPilotPortalEnabled()` fails closed.

## [0.12.0] - 2026-12-21

Release B, tasks B0 and B1 (foundation). Schema and database tests only. Nothing in Release B is user-facing or enabled: there is no service code, route, page or module for it, and `ENABLE_PILOT_PORTAL` is still rejected by `src/lib/env.ts`.

### Added
- Migration `0002_release_b_schema` (generated): organization, membership, invitation, inventory_unit, quote, quote_line, booking, booking_line, reservation, creative_version, file_asset, invoice, payment_record, delivery_event, evidence, incident, report and settlement, with UUID keys, `timestamptz`, optimistic `version` columns, integer pesewas (GHS), text enums with CHECK constraints, unique indexes and restricting foreign keys. Drizzle schema in `src/db/schema/{tenancy,inventory,commercial,delivery}.ts`.
- Migration `0003_release_b_constraints` (hand written, reviewed): `btree_gist`, `reservation_positive_range`, the `reservation_active_exclusion` constraint (active HELD or COMMITTED rows exclusive per unit and `[start, end)` date range), a sellable-unit guard on reservations, and immutability triggers for accepted quotes and their lines, booking lines, creative bytes, invoices (void is final), payment records and published report revisions. A booking can only be created from an accepted, non-conditional quote of the same organization.
- Integration tests: empty apply, upgrade from the v0.11.0 schema (0000+0001) with synthetic rows preserved, exclusion constraint including concurrent holds, owner-column, check, unique, foreign key and trigger tests, and least-privilege role coverage of the new tables.
- `pnpm db:rehearse` now also upgrades the real v0.11.0 migration set to the latest with data present, checks the exclusion constraint and triggers, and includes them in the backup and restore check.

### Changed
- `docs/05-deployment-and-qa.md` GRANT guidance and rehearsal description cover the Release B tables; `docs/adr/0006` records the schema decisions; `docs/03-data-and-api.md` lists where B1 column choices go beyond the table.
- README gains a "Release B status" section.

### Fixed
- Integration tests no longer depend on the PostgreSQL major version for `ON DELETE RESTRICT` violations. CI (PostgreSQL 17) reported SQLSTATE 23503 where the embedded PostgreSQL 18.7 reports 23001. `expectPgError` now accepts a list of codes, and `PG.restrict` (23001 or 23503) is used for every restrict assertion, which still names the exact constraint. No schema constraint was changed.

### Known gaps
- Integration tests were run locally only on embedded PostgreSQL 18.7. PostgreSQL 17 is exercised only by CI.
- `btree_gist` is verified only on the embedded PostgreSQL used by the tests (v1.8). It is not verified on Neon. Run `CREATE EXTENSION btree_gist` and `pnpm db:rehearse` on the real provider before any Release B deployment.
- Backup and restore stays NOT VERIFIED where `pg_dump` is unavailable (as in the sandbox).
- B0 stays open: physical readiness, hardware, commercial terms and the customer sign-in method are unproven owner items (`docs/release-b-readiness.md`).
- Rules that need service logic (for example quote line totals matching the quote totals, unit count equal to approved capacity, organization match between lines) are not database constraints yet. `delivery_event` and `evidence` are not append-only because docs/03 does not fix a correction policy.

## [0.11.0] - 2026-12-20

Task 11: preview readiness, repository side (Release A). Deployment is pending the founder; nothing was deployed.

### Added
- `.github/workflows/ci.yml`: lint, typecheck, unit, integration (PostgreSQL service), Playwright, build, dependency audit and secret scan on pull requests and pushes to main. It has not been run yet.
- `GET /api/health` (no login, `no-store`, noindex, database check only, 503 when the database is down).
- `pnpm db:seed:preview` with guards: `APP_ENV=preview`, `SEED_CONFIRM_SYNTHETIC=yes` and a database label that matches an allowlisted database name. `pnpm db:seed` still needs `APP_ENV=development`.
- Admin rate limits: 120 mutations and 10 exports per minute per staff user, 429 with `Retry-After` (skipped when `RATE_LIMIT_HMAC_SECRET` is unset).
- `.env.preview.example` and `.env.production.example`, and a test that keeps `.env.example` and the env contract in sync.
- Production-mode Playwright project (`chromium-production`) and a fail-closed spec.
- Integration tests for a least-privilege database role and for the 0000 to 0001 migration upgrade, plus `pnpm db:rehearse`.
- `docs/preview-runbook.md`, `docs/release-a-verification.md`, README "Release A status and verification" and a consolidated owner decisions list.

### Changed
- `APP_ENV=preview` now rejects `EMAIL_MODE=resend` (previews never send live email).

### Fixed
- Backup and restore rehearsal: `pg_restore` was called without `--dbname` (it does not read `PGDATABASE`), so CI failed with "one of -d/--dbname and -f/--file must be specified". It now restores with `--dbname=<target database name>`; credentials stay in `PG*` variables. CI installs `postgresql-client-17` only when the runner's `pg_dump` is older than 17, because `pg_dump` refuses a newer server.

### Known gaps
- Fixed an unhandled pg `57P01` error that made `pnpm test:integration` exit 1 on about 2 of 3 runs: scratch-database and migration pools now have error listeners. 8 consecutive runs pass.
- Backup and restore is not verified (`pg_dump` and `pg_restore` are unavailable here). CI, Neon, Vercel, Resend, Google and live Turnstile were not exercised.
- `APP_ENV=production` with `EMAIL_MODE=log` still boots (lazy env parsing); `/api/health` and the lead API return 503.

## [0.10.0] - 2026-12-23

Task 10: discovery, security headers and accessibility (Release A).

### Added
- Discovery: `sitemap.xml` (canonical public marketing routes plus eligible published placements, built per request), `robots.txt` (always disallows `/admin`, `/api`, `/login`; outside production disallows everything and names no sitemap), per-page unique title, description and canonical, Open Graph and Twitter tags, and an `X-Robots-Tag: noindex, nofollow` header outside production.
- Open Graph image generated at build time with `next/og` from the approved `keryx-stacked-for-dark.svg` logo (no new dependency, no text).
- JSON-LD: Organization and WebSite on every page (contact point only when `NEXT_PUBLIC_CONTACT_EMAIL` is set), BreadcrumbList on nested pages, FAQPage on the home FAQ. Serialized with `<`, `>`, `&`, U+2028 and U+2029 escaped. No address, rating, price, Service, Product or Offer data.
- Branded `not-found`, `error` and `global-error` pages that show no stack, message or digest.
- Unit, integration and Playwright coverage for the builders, the sitemap eligibility and the preview-mode responses.

- Security headers and CSP (`src/lib/security-headers.ts`): CSP with Turnstile allowances, nosniff, Referrer-Policy, Permissions-Policy, X-Frame-Options, COOP, HSTS in production only, and `private, no-store` on `/admin`, `/login`, `/api/v1/admin`, `/api/auth` and `/api/cron`.
- Accessibility coverage: axe over every public, form and admin route, keyboard-only form submission, skip link, mobile menu Escape and focus return, target size and reduced motion checks, and a brand token contrast unit test.
- Synthetic screenshots of the 404 and root error pages at 360 and 1440 under `docs/screenshots`.
- Playwright CSP-violation, header and client-bundle leak tests, an admin log PII integration test, an export-truncation notice and CSV download link on the admin leads page, and `security:audit` and `security:secrets` scripts.

### Changed
- Deep teal is now `#087A76` (was `#087D79`): teal text on cream measured 4.49:1, now 4.67:1; white on teal is 5.18:1. Logo files are unchanged.
- The lead form honeypot input is named `fld_q7` (id `f-trap`), neutral and non-semantic; the API field stays `honeypot`.
- Placement photos use `loading="lazy"` and `decoding="async"`.
- Zod runs without code generation in the browser form bundle so the CSP needs no `'unsafe-eval'`.
- Default title is now "Keryx | Wall & Digital Screen Advertising in Greater Accra". The site origin is validated as https in production wherever metadata is built.

## [0.9.0] - 2026-12-22

Task 9: notifications (Release A).

### Added
- Resend email adapter and a log adapter, owner and visitor transactional templates, and an outbox worker with leases, bounded retry with backoff, and a provider idempotency key. Request-triggered delivery after a lead commits never fails the submission.
- Optional secured `GET /api/cron/outbox` (404 unless `CRON_SECRET` is set, bearer check, bounded batch).
- Admin visibility: notification status, attempts and next attempt on the lead page, an email indicator in the leads list, overview counters with a pending over 30 minutes alert, and an `/admin/outbox` page with status filter and manual retry. No email addresses or message text are shown.
- Playwright coverage with axe in `tests/e2e/leads/notifications.spec.ts` and synthetic screenshots `docs/screenshots/admin-notifications-*.png` and `admin-outbox-*.png`.
- README, docs/03, docs/04 and docs/06 describe `EMAIL_MODE`, `RESEND_API_KEY`, `EMAIL_FROM`, `LEAD_NOTIFICATION_TO`, `CRON_SECRET` and founder setup steps.

### Changed
- Admin navigation gains Outbox. Admin empty-state screenshots were recaptured for the new nav.

### Known limits
- The Resend adapter was tested only with mocked HTTP. No real email was sent and no Resend account was used. Verify with one real lead after setup.
- No cron schedule is committed; Hobby plans allow only daily cron.

## [0.8.0] - 2026-12-21

Task 8: catalog manager (Release A).

### Added
- Catalog services and admin API for sites, placements, readiness records and public settings, with optimistic concurrency, audit events and a publish gate (all six readiness requirements verified and unexpired or explicitly not required with a reason, specs, photo file present).
- Admin UI: `/admin/locations` list, new site, site editor with readiness checklist, publish preview, publish, unpublish, pause and archive with required reasons, photo, specs and price fields; `/admin/settings`.
- Public catalog: filtered `/locations` (format, area, cursor), `/locations/[slug]` detail with specs, photo and approved price only, `GET /api/v1/placements`. Stale links 404 once a placement is unpublished or its readiness expires. Everything is hidden when `ENABLE_PUBLIC_INVENTORY` is not `true`.
- Playwright gate: third app and database (`scripts/e2e-catalog-server.ts`), projects `chromium-catalog-empty` and `chromium-catalog`, covering the empty state, create and publish, unpublish 404, expiry, flag off, axe, and no overflow at 320, 360, 768 and 1440 px.
- Synthetic screenshots `docs/screenshots/catalog-*.png`.

### Changed
- `scripts/e2e-leads-server.ts` and `scripts/e2e-seed-session.ts` accept env overrides so the catalog server can reuse them.

### Known limits
- No locations are published by default; seed data stays draft.

## [0.7.0] - 2026-12-20

Task 7: lead inbox and admin (Release A).

### Added
- Admin services with in-service authorization (active ADMIN, verified email, re-read from the database): overview counters, filtered keyset-paginated lead list, lead detail with notes, audit timeline and notification status, optimistic-concurrency updates (state transitions with required reasons, owner, follow-up date), append-only notes, CSV export (ADMIN only, capped at 1000 rows, formula-injection neutralized, audited), outbox list and retry (re-queue only, nothing is sent).
- Route Handlers under `/api/v1/admin` (leads, lead by id, notes, export, outbox, outbox retry), private and no-store, with trusted-origin checks on mutations.
- Admin UI: side navigation with only Overview and Leads, `/admin` real counters and an actionable empty state, `/admin/leads` filters (type, state, unread, search), desktop table, mobile cards, previous and next pagination, error state, and `/admin/leads/[id]` with read-only contact, brief, source and consent, state/owner/follow-up/note forms (server actions through the same services), conflict message on stale versions, and notification retry. Pages are `noindex`.
- Tests: Vitest and real-PostgreSQL integration tests for services and routes; Playwright for empty state, seeded list, filters, pagination, state change with a note, conflict, retry, denial, axe and no horizontal overflow at 320, 360, 768 and 1440 px. New Playwright project `chromium-leads-empty` runs first so zero counters are asserted on an empty database.
- Synthetic screenshots of the overview, empty state, list, detail, error and denied states.

### Changed
- Staff cookies are secure whenever the base URL is https. Revoking staff needs an active ADMIN actor and refuses to remove the last active ADMIN.
- `/admin` is now the Overview page; the placeholder text was removed.

### Known limits
- Retried notifications are only re-queued. Delivery arrives with Task 9. Better Auth rate limiting still needs the Task 10/11 review.

## [0.6.0] - 2026-12-20

Task 6: staff authentication (Release A).

### Added
- Better Auth 1.7.31 with Google as the only provider, database sessions (7 days), verified email check, `staff` membership policy (ADMIN only), per-request revocation, `requireStaff` and `guardStaffRoute`, `/api/auth/[...all]`, and the owner-run `pnpm admin:bootstrap` script (see ADR 0002).
- `/login`: staff sign in with a "Continue with Google" button. No public sign-up. `noindex`.
- `/admin`: server-gated shell showing the signed-in staff identity and sign-out. Anonymous visitors are redirected to `/login`; signed-in users without verified, active ADMIN access see a denial state. Leads, Locations and Settings are stated as arriving in later tasks. Not linked from the public navigation.
- `Cache-Control: private, no-store` on `/login` and `/admin`.
- Tests: Vitest and integration tests for policy, bootstrap and revocation; Playwright for the anonymous redirect, `/login` with axe, and staff, non-staff, unverified and inactive sessions seeded into the disposable test database (`scripts/e2e-seed-session.ts`, `APP_ENV=test` only). Synthetic screenshots of login, admin and the denied state.
- Docs: founder checklist for the Google OAuth client, redirect URIs, MFA and bootstrap.

### Known limits
- The live Google OAuth flow was not run (no external network in the sandbox). MFA is enforced by Google if the owner enables it; the app does not verify it.

## [0.5.0] - 2026-12-20

Task 5: public forms (Release A). Forms are live only when `ENABLE_PUBLIC_LEADS` is exactly `true`.

### Added
- `/request-quote` is the advertiser form; `/partners` carries the partner (HOST) enquiry form in a new "Tell us about your wall or venue" section (`#enquire`). Server pages with one small client component (`src/components/forms/LeadForm.tsx`).
- Client and server validation with the same Zod schema (`src/modules/leads/schema.ts`). Enum constants moved to the client-safe `src/modules/leads/constants.ts` (re-exported by `src/db/schema/leads.ts`) so no drizzle or pg code reaches the browser.
- Accessibility: labels, inline errors with `aria-invalid` and `aria-describedby`, an error summary that takes focus on every failed submit, disabled pending state with `aria-busy`, 48px targets, autocomplete attributes, honeypot hidden from assistive technology and keyboard, separate unchecked marketing opt-in, privacy acknowledgement linking to `/privacy` (draft).
- Idempotency-Key from `crypto.randomUUID`, kept in `sessionStorage`. Retries after a timeout, network failure, 422, 429 or 503 reuse it; success, a 409 or a changed payload gets a new one. After any non-201 the Turnstile widget is reset (single-use tokens) while the key is kept.
- Turnstile renders (and its script loads) only on the two form pages and only when `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set. A Cloudflare dummy site key outside production uses the offline test adapter with the documented test token and loads nothing.
- Responses: success only on a 201 with a well-formed `KX-` reference from the server; 422 field errors, generic 422 (honeypot), 429 with Retry-After text, 503, 409 and network failure are mapped. Copy never says booked, confirmed or reserved and promises no response time.
- Query preselection: `format` (WALL, SCREEN, BOTH, UNSURE) and `placement` (public slug, only when inventory is enabled and the placement is eligible). `PublicPlacement` now includes `id`, which the form submits as `placementId`.
- UTM capture from `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` only, values up to 100 characters of `A-Za-z0-9._~+- `. `document.referrer` is never read.
- Tests: Vitest for form helpers; Playwright for both forms (DB row counts, KX reference, validation focus, honeypot, same-key retry, 429, UTM, axe) and direct API cases against a leads-enabled build with its own disposable PostgreSQL (`scripts/e2e-leads-server.ts`, project `chromium-leads` on port 3101); disabled-mode spec on the existing flags-off build. Form screenshots in `docs/screenshots/`.

### Changed
- Disabled mode keeps the "Enquiries are not open yet" copy and shows verified contact options only when configured. Leads also stay closed if the Turnstile site key is missing, or a dummy key is used in production.
- `/contact` button and `/privacy` draft text no longer say enquiries are closed when the flag is on. `/request-quote`, `/partners` and `/contact` render per request.
- `next.config.ts` honours `NEXT_DIST_DIR` (used only by the e2e leads build).

### Fixed
- Lead honeypot: a non-string or over-500-character value is no longer coerced to "absent". Any present non-empty value is treated as spam (generic 422, nothing stored). Regression tests added.
- Rate limiting buckets IPv6 sources by their /64 prefix so one subscriber cannot rotate addresses to avoid the limit.

### Decisions
- Partner form lives on `/partners` instead of a new route: the page already existed, its old "Become a host" button pointed at the quote page, and one page avoids another placeholder.
- UTM `term` and `content` are validated in the browser but not sent: the schema and `lead` table store only source, medium and campaign, so extending them would need a migration for data nobody reads yet.
- The end date field is the schema's exclusive end ("first day after your campaign finishes").
- Client validation also reports the missing contact and area rules in the same pass, because Zod skips cross-field rules while a field type check fails.
- The submit button stays disabled until hydration so a native submit cannot put details in the URL.
- Rejected, invalid and replayed requests count toward 5 per 15 minutes. E2E tests give each test its own `x-real-ip` bucket (trusted by the service by design).

### Notes
- Contact options with `NEXT_PUBLIC_CONTACT_EMAIL`/`WHATSAPP` set in disabled mode are not covered by e2e (values are inlined at build time); `ContactOptions` is unchanged.
- No CSP or security headers exist yet; Task 10 owns them and must allow `challenges.cloudflare.com` for Turnstile.

## [0.4.0] - 2026-12-20

Task 4: lead intake service (Release A). No public form UI yet (Task 5) and no email sending (Task 9).

### Added
- `POST /api/v1/leads` Route Handler (Node runtime, POST only, no anonymous lead retrieval) delegating to `src/modules/leads/{schema,types,service,repo}.ts`.
- Validated ADVERTISER and HOST payloads per docs/02: name 2-100, email or E.164 phone, organisation 2-120, interest, area or verified `placementId`, paired dates with exclusive end after start, brief up to 1500, separate marketing opt-in defaulting to false, privacy acknowledgement and accepted version (`v1`), host type, venue category and optional authority. Email is lowercased, phones normalized to E.164 (a Ghana national number such as `024...` becomes `+233...`), control characters rejected, invalid UTM values dropped.
- Status codes: 201 created, 400 malformed JSON, 403 untrusted origin, 409 same Idempotency-Key with a different payload, 413 body over 16384 bytes (16 KiB), 422 field errors, 429 with `Retry-After`, 503 when `ENABLE_PUBLIC_LEADS` is not exactly `true`, dependencies are unavailable, Turnstile is unreachable (fails closed) or the database fails.
- Idempotency: keyed HMAC digest of the normalized payload (captcha token and honeypot excluded). Replays return the stored status and body without re-verifying Turnstile. A unique `(scope, key)` claim inside the transaction means concurrent same-key requests produce exactly one lead and one outbox row.
- One database transaction writes the lead, outbox row (`LEAD_CREATED`, references only), audit event (type and request id only) and idempotency response. No network call happens inside it. References are random `KX-XXXXXXXX` with collision retry.
- DB rate limiting: atomic upsert on `rate_limit_window` keyed by an HMAC (`RATE_LIMIT_HMAC_SECRET`) of the trusted source, 5 per 15 minutes and 20 per day. No raw IP is stored.
- Turnstile server verification (`src/lib/turnstile.ts`); the offline test adapter is used only for Cloudflare dummy secrets and is refused in production.
- `findPublicPlacementById` in `src/lib/catalog.ts` re-checks a placement against the same public gate; stale locations return an actionable `placementId` field error.
- Redacted structured logger with request IDs (`src/lib/logger.ts`), minimal `enqueueOutbox` and `recordAuditEvent` helpers, and the `DbExecutor` type.
- Unit tests and real-PostgreSQL integration tests: replay, 409, concurrent same-key, invalid, honeypot, Turnstile failure, rate limits, stale placement, database outage, transaction rollback and PII absence from logs and rows.

### Decisions
- Trusted-proxy assumption: the client source is read only from `x-vercel-forwarded-for` or `x-real-ip`, which Vercel overwrites at the edge. `x-forwarded-for` is never trusted. Off Vercel without such a header, all requests share one `unknown` bucket (stricter, not bypassable).
- Origin must be present and match `APP_URL` or `NEXT_PUBLIC_SITE_URL`.
- A honeypot hit returns a generic 422 and stores nothing.
- `Idempotency-Key` is required (8 to 128 characters of letters, digits and `- _ : .`) and kept 24 hours.
- A concurrent duplicate may spend a second Turnstile token before it loses the idempotency claim; a real single-use token could then make that duplicate fail with 422 instead of replaying.
- Rejected (429) requests increment the 15 minute window only. No migration was needed. `budget_range` bands stay provisional.

## [0.3.0] - 2026-12-20

Task 3: public foundation (Release A).

### Added
- Shared layout: skip link, header with logo and responsive keyboard-accessible menu, footer, landmarks, visible focus, 48px touch targets and reduced-motion support.
- Pages: `/`, `/advertise`, `/advertise/wall`, `/advertise/screens`, `/locations`, `/partners`, `/about`, `/contact`, `/privacy`, `/terms`, `/request-quote`.
- `src/lib/catalog.ts`: `getPublicPlacements()` returns `[]` unless `ENABLE_PUBLIC_INVENTORY` is `true`, then only READY, published, readiness-verified and unexpired placements, selecting public fields only.
- `src/lib/seo.ts`: robots helper. Indexing only when `APP_ENV=production`; privacy and terms are noindex in every environment.
- Playwright e2e (`pnpm test:e2e`) with `@playwright/test` 1.66.1 and `@axe-core/playwright` 4.14.1: rendering, noindex, overflow at 320/360/768/1440, skip link, mobile menu, touch targets, empty locations state, axe (no serious or critical violations). Optional screenshot spec (`SCREENSHOTS=1`) and screenshots in `docs/screenshots/` at 360, 768 and 1440.

### Decisions
- `/request-quote` is a minimal honest page stating enquiries are not open yet, because the form belongs to a later task. CTAs link to it instead of being removed, so navigation stays stable. It shows contact details only if configured.
- No `/resources` route: there is no reviewed content yet.
- Contact email and WhatsApp render only when `NEXT_PUBLIC_CONTACT_EMAIL` / `NEXT_PUBLIC_WHATSAPP_NUMBER` are set. No prices, testimonials, partner logos, social links or legal identity.
- Privacy and terms are marked draft and noindex until the founder approves them.
- Accepted interim: every call to action leads to `/request-quote`, which states enquiries are not open. The page opens with that message and the form arrives in Task 5. The contact page secondary button is labelled "Enquiries are not open yet".
- The catalog degrades to the empty state (and logs only the error name) if the database read fails. The inventory flag is parsed by `isPublicInventoryEnabled()` in `src/lib/env.ts`, the same rule as the env schema.
- Eligibility SQL is covered by `tests/integration/catalog.test.ts`; draft legal page noindex wiring by `src/app/legal-robots.test.ts`.

### Test status
- e2e ran locally with the sandbox's preinstalled Chromium headless shell (revision 1232) via `PLAYWRIGHT_CHROMIUM_EXECUTABLE`, because `playwright install chromium` could not download. CI must run `pnpm exec playwright install --with-deps chromium`.

## [0.2.0] - 2026-12-20

Task 2: database foundation (Release A).

### Added
- Drizzle ORM schema for Release A in `src/db/schema/` (identity, leads, catalog, ops) with reviewed SQL migrations in `drizzle/`, including a hand-written custom migration for triggers.
- Tables: Better Auth `user`, `session`, `account`, `verification`; `staff`, `lead`, `lead_note`, `site`, `placement`, `readiness_record`, `public_settings`, `outbox`, `idempotency`, `rate_limit_window`, `audit_event`. No Release B tables.
- Database-enforced invariants: append-only `lead_note` and `audit_event` (UPDATE, DELETE and TRUNCATE rejected), immutable lead consent, source and reference fields, singleton `public_settings`, unique keys for lead reference, idempotency scope+key, outbox event key, rate-limit window and public slugs, and CHECK constraints for states, note length and non-negative pesewas.
- Lazy, server-only pooled `pg` client (`src/db/client.ts`) using `DATABASE_URL`; migration script using `DATABASE_MIGRATION_URL` only.
- Scripts: `db:generate`, `db:migrate`, `db:seed`, `test:integration`.
- Development-only synthetic seed (`scripts/seed.ts`), idempotent, refuses unless `APP_ENV=development` exactly.
- Integration tests against real PostgreSQL (fresh empty database per file, real migrator): migrations, constraints, triggers, transactions, concurrency, seed.
- `drizzle-orm` 0.45.4, `pg` 8.23.1, `@types/pg` 8.23.1, `drizzle-kit` 0.31.11, `tsx` 4.23.16, and test-only `embedded-postgres` 18.7.0-beta.19.
- `TEST_DATABASE_URL` in `.env.example`; database and integration test documentation in the README.
- ADR 0001 updated with database package versions, peer checks and decisions.

### Decisions
- Enums are `text` with `CHECK` constraints, not `pgEnum`.
- `budget_range` bands are provisional and need founder review.
- `readiness_record` uniqueness: a partial unique index allows one current row (PENDING, VERIFIED, NOT_REQUIRED) per subject, with REVOKED and EXPIRED kept as history.
- `embedded-postgres` is beta-tagged (bundles PostgreSQL 18.7) and test-only. It requires owner approval and is allowed by `pnpm-workspace.yaml` `allowBuilds`.
- Root sandboxes need an `unshare` wrapper, handled by `tests/integration/run.ts`.
- CI should run Node 22 with a PostgreSQL service and `TEST_DATABASE_URL`.
- The app uses a pooled `DATABASE_URL`; migrations use a direct `DATABASE_MIGRATION_URL`.
- The Better Auth schema was generated with `@better-auth/cli` 1.4.21 in a scratch directory against better-auth 1.7.31 and is not installed in the repo. Task 6 must recheck it.

## [0.1.0] - 2026-12-20

Task 1: project bootstrap (merged as PR #1, commit 83d67d9).

### Added
- Next.js 16.5.3 App Router application with React 19.3.1, strict TypeScript 5.9.3, Tailwind CSS 4.3.5, ESLint and Vitest.
- Fail-closed, lazily parsed environment schema (`src/lib/env.ts`) and client-safe `src/lib/public-env.ts`, with feature flags defaulting off.
- Pre-launch placeholder page, `noindex` unless `APP_ENV=production`, with self-hosted Fontsource fonts.
- ADR 0001: stack versions, decisions and directory boundaries.

[Unreleased]: https://github.com/naviwarernd/keryx/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/naviwarernd/keryx/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/naviwarernd/keryx/releases/tag/v0.1.0
