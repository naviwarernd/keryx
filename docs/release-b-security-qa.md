# Release B security QA

Status: B11. Section 1 and 2 are the known-gap triage and the maker-checker settings. Sections 3 to 12 describe the automated security suites, what each proves, how to run it and what it does NOT prove. Real run results (counts, dates, versions) are in `docs/release-b-verification.md`, not here.

Everything here is tested with synthetic fixtures and test adapters. Nothing in Release B is enabled in production (`ENABLE_PILOT_PORTAL` fails validation when `APP_ENV=production`).

## 1. Known-gap triage

Source: `CHANGELOG.md` ("Known gaps" and "Known limits" sections) and ADRs 0004 to 0013. Severity is the author's judgement for a one-founder pilot with synthetic data: **High** can lose money, leak data or break an invariant if left; **Medium** weakens a control or misleads staff or members; **Low** is a convenience or hardening item; **Owner** needs a founder, legal or provider decision that software cannot make; **External** cannot be verified without an environment the sandbox does not have.

"Fixed in B11" means a code change and tests landed in B11 FEAT-002 (ADR 0014 records the decisions). "Not fixed" items are documented recommendations, not built.

| # | Gap (source) | Severity | Recommended action | Status |
|---|---|---|---|---|
| 1 | No maker-checker on payment verification. The admin who reported a payment may verify it (ADR 0009, CHANGELOG 0.16.0) | Medium | Optional env `PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF`. Set true in production once there are two active ADMIN accounts. | **Fixed in B11** (default false so a one-ADMIN pilot works; `.env.production.example` recommends true) |
| 2 | Upload token reuse can overwrite the stored object, and a second completion call replayed the first version (ADR 0010 follow-ups) | Medium | Completion is single-use per asset. The test store refuses a second write to a key. The real adapter must use no-overwrite semantics. | **Fixed in B11** (second complete answers 422 `INVALID_TRANSITION`; test store answers 409 on reuse). The real adapter does not exist (row 9). |
| 3 | No separation of duties on scan override then approve (ADR 0010) | Medium | Optional env `CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF`: the admin who overrode a scan cannot approve that file. | **Fixed in B11** (default false; production example true) |
| 4 | A renewal request while an open renewal lead exists returned a success and silently dropped the new brief (ADR 0011) | Medium | Typed 409 `RENEWAL_ALREADY_OPEN` with the open reference, in API and UI. | **Fixed in B11** |
| 5 | Renewal form errors were not tied to their inputs (B11 brief; B7 accessibility follow-up) | Low | `aria-describedby` on each field error. | **Fixed in B11** |
| 6 | Cancellation refund or credit amount is not linked to a refund record (ADR 0009) | Medium | Visible reminder on the cancelled booking until recorded adjustments of the matching kind equal the declared amount (OUTSTANDING, SETTLED, EXCEEDS). Reminder only: it blocks nothing and moves no money. | **Fixed in B11** (reminder, not a database link) |
| 7 | B10 REPORTED payments warn on a statement but approval does not need an acknowledgement (ADR 0013) | Medium | `acknowledgeReportedPayments` is required to approve a statement while REPORTED payments exist. The audit row carries a count only. | **Fixed in B11** |
| 8 | Settlement payout cap and "PAID needs a payout row" are enforced only in the service (ADR 0013) | Low | A trigger needs a cross-revision net calculation. The freeze trigger and the append-only payout table already stop edits after the fact. Revisit if more than one staff member writes payouts. | Not fixed (not simple; documented) |
| 9 | No Vercel Blob adapter, `vercel-blob` mode answers 503 and blocks scheduling (CHANGELOG 0.17.0, ADR 0010) | High for production, none for the pilot with the flag off | Build the adapter against the installed package and a real store, with no-overwrite semantics, then verify on a preview. | Not fixed (needs package and a real store) |
| 10 | No real malware scanner. Uploads stay QUARANTINED until an audited override (CHANGELOG 0.17.0, ADR 0010) | High for production | Choose and integrate a scanner. Until then every upload needs a staff override, which row 3 can now make two-person. | Not fixed (provider decision) |
| 11 | MP4 refused (CHANGELOG 0.17.0, ADR 0010) | Low | Keep refusing. Video creatives stay an offline vendor process. | Not fixed (by design) |
| 12 | Quarantined assets that have a version are never purged (ADR 0010) | Low | Founder retention decision, then a purge rule. Tracked in `docs/release-b-retention.md`. | Not fixed (owner decision) |
| 13 | `creative_version.expires_at` is inert; approved creatives do not expire (ADR 0010) | Low | Decide an expiry policy first, then read the column in the gate. | Not fixed (owner decision) |
| 14 | Remote I/O inside transactions: completion, override, review and downloads read objects while holding row locks (ADR 0010) | Medium once a real adapter exists, none with the memory adapter | Move scan and hash before the transaction when a real scanner and store arrive. | Not fixed (no remote I/O exists yet) |
| 15 | Operations counters for holds due and approvals expiring are not shown (CHANGELOG 0.16.0, ADR 0009) | Low | Add two counts to the admin overview. | Not fixed |
| 16 | Payment changes after SCHEDULED or LIVE block the next move but do not flag the booking view (ADR 0009) | Medium | Add a flag on the booking view when verified funds fall below the invoice after scheduling. | Not fixed |
| 17 | Settlement editing after APPROVED or PAID "stays open until B10" (CHANGELOG 0.16.0) | Closed | The B10 `keryx_settlement_guard` trigger freezes approved and paid rows (ADR 0013). | Closed in B10 (confirmed, not new) |
| 18 | Business rules that need service logic are not database constraints: quote line totals equal quote totals, unit count equals approved capacity, organization match between lines (CHANGELOG 0.12.0, ADR 0006) | Low | Keep as service rules. The integration suites test each one. Add triggers only if a second writer to these tables appears. | Not fixed (documented) |
| 19 | `delivery_event` and `evidence` are not append-only, because docs/03 fixes no correction policy (CHANGELOG 0.12.0) | Medium | Decide the correction policy with the founder, then add append-only triggers. Report snapshots are immutable once published, which limits the impact. | Not fixed (owner decision) |
| 20 | `btree_gist` verified only on embedded PostgreSQL (1.8). Not verified on Neon (CHANGELOG 0.12.0, ADR 0005) | High for any deployment | Run `CREATE EXTENSION btree_gist` and `pnpm db:rehearse` on the real preview database before enabling Release B. The runbook step is in `docs/preview-runbook.md`. | Not fixed (External) |
| 21 | Backup and restore NOT VERIFIED where `pg_dump` is unavailable (CHANGELOG 0.12.0, 0.11.0) | High for production | Rehearse `pg_dump` and `pg_restore` where the tools exist (CI or a developer machine) and on the Neon plan chosen. | Not fixed (External) |
| 22 | PostgreSQL 17 was exercised only by CI in earlier releases (CHANGELOG 0.12.0) | Low | B11 runs the integration suite on PostgreSQL 17 and 18 and records the results in `docs/release-b-verification.md`. | Addressed by B11 verification, not a code change |
| 23 | Live Google sign-in not exercised (CHANGELOG 0.6.0, ADR 0011) | High for production | Founder verifies the real OAuth flow on the preview. MFA is enforced by Google only if the owner enables it. | Not fixed (External, Owner) |
| 24 | Resend adapter tested with mocked HTTP only (CHANGELOG 0.9.0) | Medium | Send one real lead notification on the preview after setup. | Not fixed (External) |
| 25 | `APP_ENV=production` with `EMAIL_MODE=log` still boots because env parsing is lazy; health and the lead API return 503 (CHANGELOG 0.11.0) | Low | Accept. The failure is closed and visible. | Not fixed (by design) |
| 26 | No cron schedule committed; Hobby plans allow daily cron only (CHANGELOG 0.9.0) | Low | Founder chooses a plan and schedule. The outbox also drains after request commits. | Not fixed (Owner) |
| 27 | Better Auth rate limiting needed a review (CHANGELOG 0.7.0 "Known limits") | Low | Covered by the B11 rate-limit tests of staff writes and portal writes. Auth endpoint limits stay a provider default. | Partly addressed in B11 (later feature) |
| 28 | No real authorized CMS or device log sample exists (B9, ADR 0012) | High for acceptance | Obtain a sample under B8. Reports are only tested on synthetic logs. B9 acceptance stays unmet. | Not fixed (Owner, External) |
| 29 | Report uptime is never KNOWN, at most PARTIAL (ADR 0012) | Low | Keep. No source states that a screen was on. | Not fixed (by design) |
| 30 | Hosts have no login, no host portal, no payouts or transfers (ADR 0013) | Low | Out of scope for the pilot. Statements are prepared and paid manually. | Not fixed (by design) |
| 31 | No dispute incident type exists, so no dispute check on statements (ADR 0013) | Low | Add the type and a statement blocker if disputes occur. | Not fixed |
| 32 | Real agreements, tax amounts and receipts need founder or accountant validation (ADR 0013) | High for money | Founder or accountant validates every host share and tax line before any real statement. | Not fixed (Owner) |
| 33 | B0 owner items: physical readiness, hardware, commercial terms and the customer sign-in method are unproven (`docs/release-b-readiness.md`, CHANGELOG 0.12.0, ADR 0004) | High for launch | Founder completes `docs/release-b-readiness.md`. B8 and B12 stay unticked. | Not fixed (Owner) |
| 34 | No self-service link from a lead to an organization, and no suspend or archive of an organization (ADR 0006, ADR 0007 "Not done in B2") | Low | Add when a second operator needs it. Membership revocation exists. | Not fixed |
| 35 | Invitation tokens are delivered by hand because no email is sent (ADR 0007) | Low | Decide on invitation email after the pilot. The token is shown once and only its hash is stored. | Not fixed (by design) |
| 36 | The portal and admin flag is false in production by validation (ADR 0004, ADR 0007) | Control, not a gap | Lift only through a reviewed change after B12 and founder approval. | Not changed |
| 37 | Locations are not published by default and seed data stays draft (CHANGELOG 0.8.0) | Low | Founder publishes real locations after review. | Not fixed (Owner) |

## 2. Maker-checker configuration (ADR 0014)

| Variable | Default (dev, test) | Production example | Effect when `true` |
|---|---|---|---|
| `PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF` | false | true | `verifyPayment` answers 403 when the caller is the staff user who reported that payment. Nothing is written. |
| `CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF` | false | true | `reviewCreative` APPROVE answers 403 when the caller is the staff user who overrode the scan of that file. REJECT is not restricted. A file with a clean scan has no override and is not restricted. |

Both are read only for the literal string `true`. Turning either on with a single active ADMIN makes the guarded step impossible for that admin, so enable them only once a second ADMIN exists. Rejecting a payment is not restricted by the flag.

## 3. How the Release B surface is enumerated

`tests/helpers/route-enumerator.ts` walks `src/app` and lists every route handler method, page and server action file under `api/v1/admin`, `api/v1/portal`, `api/cron`, `(portal)` and `admin`, minus an explicit Release A allowlist (leads, outbox, settings, sites, locations, catalog placement publishing, the Release A cron). A route under those roots is therefore Release B by default.

`tests/helpers/release-b-registry.ts` has one line per route method, page and action with its family (`admin`, `portal`, `portal-session`, `portal-upload`, `admin-upload`, `cron`, `page`, `action`).

`tests/unit/release-b-route-coverage.test.ts` fails when the enumeration and the registry differ: a new route without an entry fails, and so does an entry whose route was deleted. The same registry drives every matrix below, so adding a registry entry means the route is exercised for every principal with the flag on and off.

Demonstration (done once for FEAT-003 and reverted): adding `src/app/api/v1/admin/zz-probe/route.ts` made the coverage test fail with `Release B routes without an entry in tests/helpers/release-b-registry.ts: GET api/v1/admin/zz-probe`.

## 4. Authorization matrix

Principals (all synthetic users with database sessions, built in `tests/integration/helpers/world.ts`):

| Principal | Meaning |
|---|---|
| anonymous | no session cookie |
| unverified | signed in, email not verified |
| plain | signed in and verified, not staff, not a member |
| staff | active ADMIN with a verified email |
| inactiveStaff | staff row with `active = false` |
| adminA | ADVERTISER_ADMIN of organization A |
| viewerA | ADVERTISER_VIEWER of organization A |
| adminB | ADVERTISER_ADMIN of organization B (another organization) |
| revokedA | membership of A with status REVOKED |

Expected outcomes, asserted by `tests/integration/authz-matrix.test.ts` for every registry route handler (flag on):

| Family | anonymous | unverified | plain, inactiveStaff, members (any), revoked | staff | Notes |
|---|---|---|---|---|---|
| admin | 401 UNAUTHENTICATED | 403 FORBIDDEN | 403 FORBIDDEN | reaches the handler (no 401, no 403, no 5xx) | Denial body is `{error:{code}}` only. Nothing written. |
| portal (booking, asset, report routes) | 401 | 403 | plain, staff, inactiveStaff, revokedA, adminB: **404 identical to a nonexistent record** (same status, code and message) | not a member: 404 | adminA reaches own records (200 for the booking and list reads). viewerA: reads 200, every write 403. |
| portal list (`GET /portal/bookings`) | 401 | 403 | adminB gets 200 with only organization B data | not a member: 404 | Organization A ids, names and sentinel are never in any response to another principal. |
| portal-session (invitation accept) | 401 | 403 | any verified signed-in user reaches the handler | same | A bad token is a 4xx, never 401/403/5xx from the guard. |
| cron | 401 without or with a wrong bearer (wrong value, wrong length, no `Bearer ` prefix) | | | | 200 with the secret, `no-store`, body carries counts only. 404 without `CRON_SECRET` is covered by `reservations-cron-unset.test.ts` and `creatives-routes.test.ts`. |
| admin-upload, portal-upload (test adapter) | 401 without a scoped token for every principal | | | | A session is never authority for these routes. |

Flag off (`ENABLE_PILOT_PORTAL` unset, `false`, `TRUE`, `1`, or `true` with `APP_ENV=production`): every Release B route handler is **404 with `private, no-store`** for anonymous, staff, adminA and viewerA, with the `NOT_FOUND` envelope (cron: plain 404), and **every table row count is unchanged** (`snapshotAll` counts all tables in the public schema before and after).

Server actions (`tests/integration/authz-actions-matrix.test.ts`): every Release B action in the registry is called directly with a form whose id fields are a well formed nonexistent UUID. Flag off: `notFound` for every principal (before any session or database read), zero side effects. Flag on: anonymous gets the `/login` redirect, every other non-staff principal and inactive staff get `notFound`, staff never crashes, and denied calls write nothing.

Pages: Next cannot render a page in vitest, so `tests/unit/release-b-page-guards.test.ts` checks on source that in every Release B page the flag guard comes before the first await or read. `tests/e2e/flag-off-matrix.spec.ts` requests every enumerated page and route handler against the flag-off build (port 3100): handlers are 404 with `no-store`, portal pages are 404, admin pages end at 404 or `/login` with no Release B heading.

Not proven here: server action CSRF. Next.js compares the `Origin` and `Host` headers of action requests itself, which cannot be exercised by calling the function. The Playwright journey (FEAT-004) uses real form posts.

## 5. CSRF and origin on every mutating route

The matrix repeats every mutating admin and portal handler with an otherwise authorised caller (staff or adminA, own ids) and a foreign origin, no `Origin` header and a lookalike host. Each must answer `403 ORIGIN_NOT_ALLOWED` and write nothing. The test adapter upload routes are token routes and have no cookie to forge. Better Auth keeps its own origin check on (`disableOriginCheck: false`, `disableCSRFCheck: false`); see section 9 for the one behaviour found.

## 6. Tenant isolation sweep and DTO allowlist drift

`tests/integration/tenant-isolation-sweep.test.ts` builds two organizations with a full booking each (invoice, verified payment, refund, approved creative with a verified asset, published report) and writes a sentinel (`SENTINEL-INT-<TABLE>.<COLUMN>-<hash>`) into **every internal free-text column** of every source table (list in `tests/helpers/portal-column-review.ts`, 32 columns, of which at least 22 hold a value in the fixtures). It then runs every portal read model for a member of A: organizations, bookings, booking detail, published reports, report downloads (CSV and HTML), and asserts no sentinel, no organization B identifier, DTO keys equal to the allowlists in `src/modules/portal/types.ts`, and none of `FORBIDDEN_PORTAL_KEYS` at any depth. B's booking, report and asset ids must give exactly the same not-found as random ids in every read and write service (token request, completion, renewal, asset read, both report calls). A forged claim (A's user with B's organization) and a staff user without membership are refused. Refused writes change no row. A user who belongs to both organizations sees each only when it is selected.

`tests/integration/dto-allowlist-drift.test.ts` compares the reviewed column table with the migrated database for 15 source tables. Adding, renaming or dropping a column without updating the table fails the test with the table and column name. A column reviewed as `portal` must also get a DTO field and an allowlist entry in the same change.

Limit: the sweep proves what the read models return for the fixtures it builds. A new portal query that selects a column outside the reviewed table is caught only by the drift test, and a new query that forgets the organization filter only if the isolation test reaches it.

## 7. File security regression

`tests/integration/file-security-regression.test.ts` runs through the real routes and the test storage adapter: SVG, HTML, PDF and executable bytes with a PNG or JPEG label; PNG declared JPEG and JPEG declared PNG; a PNG with a script after IEND; truncated PNG and JPEG; declared SVG, HTML, MP4, PDF, GIF, WebP, empty and path-like types; zero, negative, fractional, oversize and non-numeric sizes; a size that differs from the declared size; a body larger than the limit. Every hostile file ends REJECTED with no `creative_version`, no download for the owner or staff, and the object deleted from the store. Forged keys (traversal, absolute, empty, another asset's), a missing, garbled, flipped or another asset's token write nothing. An expired token is refused (clock moved 16 minutes). A reused token cannot overwrite the object before or after completion (409) and a second completion is refused. Quarantined, uploading and rejected assets are never downloadable by the owner or staff, and the database itself refuses a VERIFIED asset without a clean scan. A verified download always has the verified type, `nosniff`, `attachment` (inline only on `?inline=1` for JPEG and PNG), a sandboxing CSP, `private, no-store` and a generated file name, whatever query parameters are sent.

## 8. Output escaping

`tests/integration/output-escaping.test.ts` renders every generated download (delivery report CSV and HTML, host statement CSV and HTML) with ten hostile values (formula starters `=`, `+`, `-`, `@`, tab; script and image tags; an `onload` svg; a table break-out; SQL text) in booking reference, notes, site name, agreement terms and the masked payment reference. CSV cells are parsed back with an independent parser and none may start with a formula character. HTML must contain no live hostile tag. Mutation check done once: replacing `escapeHtml` with an identity function made 14 of 23 tests fail. Settlement downloads are fetched through the route (headers `attachment`, `nosniff`, `no-store`).

## 9. Findings from the B11 security suites

| # | Finding | Severity | Status |
|---|---|---|---|
| F1 | With `ENABLE_PILOT_PORTAL=true` and no `RATE_LIMIT_HMAC_SECRET`, `checkAdminRateLimit` silently skips counting, so every portal and admin write limit was off. Possible on a deployed preview | Medium (fail-open) | **Fixed**: env validation now requires the secret when the flag is on in `preview`, and it must differ from `BETTER_AUTH_SECRET`. Development and test keep skipping by design. |
| F2 | The two test-adapter upload routes (`PUT .../test-upload`) had no error handler: a database error escaped to the framework instead of the standard envelope | Low (routes exist only with `CREATIVE_STORAGE_MODE=test`, which env validation refuses in preview and production) | **Fixed**: generic 500 envelope and a log line with the error name only. |
| F3 | Better Auth accepts `POST /api/auth/sign-in/social` with a foreign `Origin` when the request carries no cookie. With a session cookie, a foreign or missing origin is refused, and a foreign `callbackURL` is refused | Low (login CSRF only starts a Google flow, grants nothing) | Documented, not changed (provider default). |
| F4 | Server action CSRF cannot be tested by calling the action | Low | Documented under section 4. |

The remaining checks in sections 4 to 8 found no product defect: the failures seen while writing them were mistakes in the tests themselves (fixture values, a rate limit hit by the test) and were fixed in the tests. No other vulnerability or fail-open case was found. That is a statement about these tests, not a proof of absence.

## 10. Rate limits

`tests/integration/rate-limits-release-b.test.ts` (time frozen inside a window): for each limiter exactly `max` requests pass, the next is `429` with `Retry-After`, `private, no-store`, the standard envelope and no side effects except the counter, and another principal still gets through. Covered: admin mutations (120 per minute), admin exports and downloads (10 per minute), portal creative writes (20 per minute), portal creative reads (120), portal booking reads (120), portal renewals (5 per 15 minutes) and invitation acceptance (10 per 15 minutes). The window resets after it passes. The counter stores an HMAC, never the user id. The fail-open without a secret (F1) is asserted together with the env rule.

## 11. Idempotency, error shape, cookies

`tests/integration/idempotency-replays.test.ts`: replays for schedule, report exception, cancel, settlement create, approve and payout return the first body with `Idempotent-Replay: true` and write nothing; a changed body under the same key is `IDEMPOTENCY_CONFLICT`; a second payout is refused. A structural test lists every Release B route that reads `Idempotency-Key` (12) and requires a named replay test for each; quote hold, release and confirm, transition, creative approval and renewal are covered in their own existing files. Routes without a key (payment reports) are protected by a unique normalized reference.

`tests/integration/error-shape.test.ts`: all application tables except the guard tables are renamed so the database raises real errors, then every Release B route is called: responses must be the documented envelope (`code`, `message`, `fields` only, plus `requestId`), never SQL, relation names, file paths, stack frames, connection strings or the `CRON_SECRET` value, always `no-store`, and the captured logs hold only event names and error names. Eleven hostile body shapes (invalid JSON, empty, array, null, bare string, 500-deep nesting, `__proto__`, wrong types, 2.2 MB, control characters, wrong content type) must give a 4xx on every mutating route and write nothing (the two no-input maintenance commands accept an empty body by design). A malformed id gives the same 404 as an unknown id.

`tests/integration/session-cookie-flags.test.ts`: with an https base URL (production and preview) every cookie Better Auth sets is `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, has the `__Secure-` prefix and no `Domain`; plain http development has no `Secure`; production refuses an http base URL; sessions last 7 days; the test session helper refuses to run outside `APP_ENV=test`.

## 12. Logs, audit, client bundles, concurrency, dependency scan

`tests/integration/log-audit-pii-journey.test.ts` runs a journey through the real routes (organization and invitation, payment report and verification, creative upload with a marker inside the PNG bytes, delivery import with raw-row markers, report publish and download, agreement, statement, approval and manual payout) with sentinels in every sensitive input, then scans every captured console line and stdout/stderr write, every `audit_event` row (all columns as JSON) and the outbox for the sentinels, the invitation token, the upload token, the storage key, the file hash, a base64 slice of the file, the payment references, clearance and payout references, e-mail addresses and session cookies. It first proves the sentinels exist in their own tables and that the log capture sees an application log line.

`tests/e2e/leaks.spec.ts` (extended): all three production builds must contain a Release B portal client marker (so the scan covers portal chunks), and no Release B environment variable name, server-side identifier, private column name or browser source map.

`tests/integration/concurrency-scale.test.ts` (real PostgreSQL, real connections): 24 overlapping wall holds (exactly one wins), 12 disjoint weeks (all win), 40 single-slot holds on an 8-slot screen (exactly 8 win, on 8 different units), mixed quantities never above 8 slots, 12 concurrent confirms (one booking, one invoice, one committed reservation), 16 concurrent payment verifications (one applies, one audit row), 12 duplicate payment reports (one row), 12 concurrent statement approvals (one approval, one audit row), 12 concurrent upload completions (one version). `KERYX_CONCURRENCY_SCALE` multiplies the counts. `pnpm test:stability -- --runs N [--scale S] --files <files> [--out file]` repeats any integration files in fresh throwaway databases and prints the number of clean runs and any flaky or always-failing test. Results are recorded in `docs/release-b-verification.md`.

Dependency and secret scans: `pnpm security:audit` (production dependencies, moderate and above) and `pnpm security:secrets` run as part of the B11 verification. Their output is recorded in `docs/release-b-verification.md` with the date.

## 13. What these suites do not prove

- Real Google sign-in, Neon, `btree_gist` on Neon, a real object store, a real malware scanner and a real device log are not exercised (rows 9, 10, 20, 23, 28 above).
- Authorization is tested with synthetic principals and database sessions, not with a live browser sign-in. The Playwright journey in FEAT-004 adds browser coverage of pages with a session.
- The matrix proves the guards of the routes that exist. It does not prove business rules; those are in the module tests.
- Timing side channels (for example the cost difference between a foreign and a missing id) are not measured.
