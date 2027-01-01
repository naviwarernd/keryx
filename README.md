# Keryx website and media operations — Kiro handoff
Version 1.0 | 19 December 2026 | Implementation specification, not deployed software

## Objective
Build a high-quality public website that turns interest in Keryx's wall and indoor screen advertising into actionable advertiser and venue-partner enquiries. Start small, expand without replatforming. The Phase 1 launch scope is the authority: **one approved existing wall and one signed indoor digital screen venue**, first in an eastern Greater Accra cluster, only after rights/approvals and presales. No existing inventory, registration, customer, partnership or audience claim is assumed. Keryx is the visual brand; keryxads is the intended identifier. Domain keryxads.com is proposed, not confirmed as purchased.

## How to use this bundle
1. Create a new **private** Git repository (e.g. keryxads-web) and open an empty local working directory in Kiro. Extract this zip so the contents of Keryx_Website_Handoff/ are the repository root. Do not nest .kiro under another directory. Do not overwrite an existing repo blindly.
2. Review `docs/01-product-blueprint.md` and `docs/06-founder-launch-checklist.md`; resolve any launch-blocking configuration. Review the existing brand assets and preserve them (provided under public/brand and public/icons).
3. In Kiro open `.kiro/specs/keryx-lead-launch/requirements.md`, design.md and tasks.md. Use the prompt in `KIRO_START_HERE.md`. Have Kiro confirm requirements and execute tasks individually, in order. Do not accept a vague "done": require real DB persistence, real auth, validation, tests and a working production build. Never connect production credentials to unreviewed generated code.
4. Set up separate development/preview and production data; use the supplied `.env.example` contract. Read `docs/05-deployment-and-qa.md`. Do not deploy the application to production until owner sign-off and privacy readiness. GitHub -> Vercel is the intended deployment.
5. Once the landing site is working and demand is being validated, explicitly authorize the SECOND Kiro spec `.kiro/specs/keryx-pilot-operations/`. It delivers approved media availability, manual quote/booking/invoice, advertiser campaign portal and evidence. No custom player until an existing signage CMS is evaluated and the operational pilot warrants it.

## Map
| File or path | Purpose |
|---|---|
| KIRO_START_HERE.md | Copy-paste kickoff and operating constraints |
| .kiro/steering/product.md | Business identity and scope guardrails |
| .kiro/steering/tech.md | Stack, security and code conventions |
| .kiro/steering/structure.md | Repo and module boundaries |
| .kiro/specs/keryx-lead-launch/{requirements,design,tasks}.md | Release A, public lead-generator and private admin |
| .kiro/specs/keryx-pilot-operations/{requirements,design,tasks}.md | Release B, pilot operations; review only until authorized |
| docs/01-product-blueprint.md | Release plan, scope, actor journeys and gates |
| docs/02-ux-content-seo.md | Site map, brand, layouts, content and discovery |
| docs/03-data-and-api.md | Data contract, API, authorization, state machines |
| docs/04-security-and-operations.md | Security, privacy, signage and operations |
| docs/05-deployment-and-qa.md | Vercel, DB, env, tests, rollback, observability |
| docs/06-founder-launch-checklist.md | Decisions that require founder input |
| public/brand/, public/icons/ | Selected production-ready logo variants and favicon assets |
| .env.example | Variable names and safe placeholders, not secrets |

All descriptions are proposed implementation decisions until approved by the founder. The current official source documents take priority over older GTM expansion assumptions; Release A is intentionally narrower than the first-live-campaign system. The principles and requirements remain authoritative even when a library version changes; record any necessary substitution in an architecture decision record (ADR), not a silent rewrite.

## Local setup (current state)
Prerequisites: Node 22 (see `.nvmrc`; Node 24 also runs locally with an engines warning) and pnpm 12 (`packageManager` in `package.json`).

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # no secrets are needed to build or run the placeholder page
pnpm dev
```

Scripts that exist: `dev`, `build`, `start`, `lint`, `typecheck`, `test` (Vitest unit tests), `db:generate`, `db:migrate`, `db:seed`, `db:seed:preview`, `db:rehearse`, `admin:bootstrap`, `test:integration`, `test:e2e`, `security:audit`, `security:secrets`.

### Database
Schema lives in `src/db/schema/`, reviewed SQL migrations in `drizzle/` (committed, including `drizzle/meta`). Triggers for append-only tables and lead immutability are in a hand-written custom migration.

- `pnpm db:generate` creates a migration after a schema change (needs no database). It must produce no diff when the schema and migrations are in sync.
- `pnpm db:migrate` applies migrations using `DATABASE_MIGRATION_URL` only (direct, migration-only role).
- `pnpm db:seed` loads synthetic data using `DATABASE_URL`. It refuses unless `APP_ENV=development` exactly (production, preview, test and unset are all refused). Data is idempotent, example.test addresses, `SYNTHETIC` names, all drafts, no prices, nothing published.
- The app pool (`src/db/client.ts`) is created lazily from `DATABASE_URL`, so `pnpm build` needs no database.

### Lead intake API
`POST /api/v1/leads` (JSON, at most 16384 bytes, `Idempotency-Key` header, same-origin `Origin`) is off unless `ENABLE_PUBLIC_LEADS=true`, which also needs `DATABASE_URL`, `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `RATE_LIMIT_HMAC_SECRET`. The rate limit trusts only `x-vercel-forwarded-for` / `x-real-ip` (set by Vercel's edge); `x-forwarded-for` is ignored. Deploy on Vercel only (or strip both headers at your proxy), because off Vercel a client could rotate them to bypass the limit. IPv6 sources are bucketed by /64. See the 0.4.0 changelog entry for status codes.

### Integration tests
`pnpm test:integration` runs against a real PostgreSQL, creates a fresh empty database per test file, and applies the committed migrations with the real migrator. It never mocks or substitutes the database.

- With `TEST_DATABASE_URL` set (role needs `CREATEDB`), that server is used. This is the CI path. In GitHub Actions, add a `postgres` service container and set `TEST_DATABASE_URL=postgres://postgres:<ci-only-password>@localhost:5432/postgres`. The workflow is `.github/workflows/ci.yml` (added in 0.11.0, not yet run).
- Without it, a throwaway embedded PostgreSQL 18 (`embedded-postgres`, a test-only devDependency) starts in a temp directory and is deleted afterwards. **This package is published only with a `-beta` tag and needs owner approval before it stays; it is never imported by app code.**
- PostgreSQL refuses to run as root. When the runner is root (some containers), `tests/integration/run.ts` re-executes itself via `unshare -U --map-user=1000 --map-group=1001` with a temporary `HOME`. Set `KERYX_TEST_UID` and `KERYX_TEST_GID` if those ids do not exist. `unshare` must be available.

Notification delivery is built (see Email notifications below). The site is `noindex` unless `APP_ENV=production`. `/sitemap.xml` and `/robots.txt` are generated from `NEXT_PUBLIC_SITE_URL` only (never the Host header); outside production robots disallows everything and no sitemap is listed. `/request-quote` is in the sitemap. `robots.txt` and `noindex` are hints to crawlers, not access control: `/admin` and `/api` are protected by authentication. The Open Graph image is rendered at build time from `public/brand/keryx-stacked-for-dark.svg` by `src/app/opengraph-image.tsx`. Stack versions and directory boundaries are recorded in `docs/adr/0001-stack-versions-and-directory-boundaries.md`.

### Public forms
`/request-quote` (advertiser) and `/partners#enquire` (partner) show a form only when `ENABLE_PUBLIC_LEADS` is exactly `true` and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is set; otherwise they show the "not open yet" copy and any configured contact options. A Cloudflare dummy site key (`1x00000000000000000000AA`) outside production uses the offline test adapter, so no Turnstile script loads. Optional query preselection: `?format=WALL|SCREEN|BOTH|UNSURE`, `?placement=<public slug>` (only with inventory enabled). UTM keys are read from the query string; term and content are not stored.

### Staff sign in
Staff sign in at `/login` with Google (Better Auth, database sessions, 7 days). There is no public sign-up and signing in grants nothing: access needs a verified Google email and an active `ADMIN` row in `staff`, re-checked on every request. `/admin` redirects anonymous visitors to `/login` and shows a denial state to signed-in users without access. It is `noindex` and sent with `Cache-Control: private, no-store`. These page checks are a convenience; Route Handlers and services enforce access themselves (`requireStaff`, `guardStaffRoute`).

Set `BETTER_AUTH_SECRET` (32+ characters), `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (see `.env.example`). Grant the first owner with `pnpm admin:bootstrap --email <verified email>` after that person has signed in once. Details: `docs/adr/0002-staff-auth-better-auth.md` and `docs/06-founder-launch-checklist.md`. The live Google flow has not been run in the development sandbox (no external network); tests seed users and sessions directly into a disposable test database.

### Admin lead inbox

Signed-in staff get a side navigation with Overview (`/admin`: real counters by stage, received windows, follow-ups) and Leads (`/admin/leads`: filters for type, state, unread and search; cursor pagination; `/admin/leads/[id]` for details, state changes with a required reason for Invalid, Duplicate and Lost, owner, follow-up date, append-only notes, audit timeline and notification status). Stale edits are refused with a conflict message. JSON endpoints under `/api/v1/admin`: `GET leads`, `GET/PATCH leads/:id`, `POST leads/:id/notes`, `GET leads/export` (CSV, ADMIN only, at most 1000 rows, formula-injection safe, audited), `GET outbox`, `POST outbox/:id/retry`. Retrying a notification only re-queues it; there is no sender until Task 9.

**Follow-up for Task 11 (see `docs/04-security-and-operations.md`):** Better Auth's built-in rate limiting keeps its counters in process memory by default, which does not hold across serverless instances (Vercel). Review it (secondary storage or a database-backed limiter, plus the trusted client IP header) before launch, together with the public lead rate limit.

### Catalog manager

Staff manage locations at `/admin/locations` (sites, placements, readiness checklist, publish preview) and `/admin/settings` (price display, public contact, terms version, founder content). A placement is public only when it is published, every readiness requirement is verified and unexpired (or explicitly not required with a reason), its specs and photo file are complete, and `ENABLE_PUBLIC_INVENTORY=true`. Photos are paths under `public/placements/` that must exist at publication. Prices show only when approved per placement and allowed in Settings. Unpublished, paused, archived or expired placements return 404 on `/locations/[slug]` and drop out of `/locations` immediately. No locations are seeded as published. JSON endpoints: `/api/v1/admin/sites`, `placements`, `readiness`, `settings`, and public `GET /api/v1/placements`.

Catalog e2e: a third app (`scripts/e2e-catalog-server.ts`, port 3102, `ENABLE_PUBLIC_INVENTORY=true`, build `.next-e2e-catalog`, info file `.e2e-catalog-db.json`) with its own disposable PostgreSQL runs `tests/e2e/catalog` (projects `chromium-catalog-empty`, then `chromium-catalog`). The flag-off check lives in `tests/e2e/leads/catalog-flag-off.spec.ts`. The servers write a synthetic 1px `public/placements/e2e-fixture.png` (gitignored, removed on shutdown). Screenshots `docs/screenshots/catalog-*.png` are synthetic test fixtures in a disposable database and are not shown on the real site.

### End-to-end tests (Playwright)
`pnpm test:e2e` builds the app, starts it on port 3100 with `APP_ENV=preview` and all flags off, and runs `tests/e2e` (project `chromium`). A second project, `chromium-leads`, runs `tests/e2e/leads` against a separate build (`.next-e2e-leads`, port 3101, `ENABLE_PUBLIC_LEADS=true`, `APP_ENV=test`, dummy Turnstile keys, `EMAIL_MODE=log`) started by `scripts/e2e-leads-server.ts` with a disposable PostgreSQL: a fresh database on `TEST_DATABASE_URL` if set, otherwise embedded-postgres. Each test uses its own `x-real-ip` so the 5 per 15 minutes rate budget is never shared. Install a browser first with `pnpm exec playwright install --with-deps chromium`. If browsers cannot be downloaded, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a local Chromium or headless shell binary. A project `chromium-leads-empty` runs first, before any lead exists, to assert the empty states. Capture docs screenshots with `SCREENSHOTS=1 pnpm test:e2e tests/e2e/screenshots.spec.ts tests/e2e/leads/screenshots-admin.spec.ts tests/e2e/leads/empty`. The `chromium-leads` build also sets a throwaway `BETTER_AUTH_SECRET`; admin specs create synthetic users and signed session cookies through `scripts/e2e-seed-session.ts`, which uses the `APP_ENV=test` helper in `src/modules/identity/testing.ts`.

## Email notifications

Each new lead queues two transactional emails in the `outbox` table: an owner notification and a visitor acknowledgement (only when the visitor gave an email). Delivery is attempted right after the lead commits and is retried by a bounded worker with leases, backoff and a provider idempotency key. Failures never fail the lead submission. Logs hold event names, outbox ids and error codes only, never addresses or message text.

| Variable | Purpose |
| --- | --- |
| `EMAIL_MODE` | `log` (default outside production, writes a log line and sends nothing) or `resend`. Production requires `resend` and refuses `log`. |
| `RESEND_API_KEY` | Resend API key. Set in the host environment only. Required for `EMAIL_MODE=resend`. |
| `EMAIL_FROM` | Sender address on a domain verified in Resend. Required for `EMAIL_MODE=resend`. |
| `LEAD_NOTIFICATION_TO` | Owner mailbox that receives new lead notifications. Required for `EMAIL_MODE=resend`. |
| `CRON_SECRET` | Optional, at least 32 random characters. Enables `GET /api/cron/outbox` (bearer auth, 25 rows per call). Unset means the endpoint answers 404. |

Staff can see status on each lead, in the leads list, on the overview (with a pending over 30 minutes alert) and on `/admin/outbox`, and can retry failed or stuck items. Honest status: the Resend adapter was only tested against a mocked HTTP layer. No real email was sent from the development sandbox, so confirm delivery with one real test lead (`docs/06-founder-launch-checklist.md`). Details: `docs/adr/0003-email-delivery.md`.

## Quality checks

`pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`, `pnpm build`, `pnpm test:e2e` (set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an installed Chromium; `SCREENSHOTS=1` also captures `docs/screenshots`), `pnpm security:audit` and `pnpm security:secrets`. Accessibility, performance and security results for 0.10.0 are in `docs/04-security-and-operations.md` and `docs/05-deployment-and-qa.md`.

## Release A status and verification

Release A was completed in 0.11.0. Repository-side preview readiness (Task 11) is done. **Deploying the preview is pending the founder**; nothing has been deployed and no real accounts or credentials were used. Task 11 stays unchecked in `.kiro/specs/keryx-lead-launch/tasks.md`, and Task 12 has not started. Release B foundation work is described in "Release B status" below.

- Founder steps: `docs/preview-runbook.md` (Vercel, Neon roles, env table, seeding, admin bootstrap, smoke tests, noindex, rollback, backup rehearsal).
- Evidence: `docs/release-a-verification.md`. Last run: lint and typecheck pass, 295 unit tests, 195 integration tests (8 consecutive clean runs), build succeeds, 129 Playwright tests passed with 34 skipped screenshot specs, no known production vulnerabilities, secret scan clean.
- Not verified: the CI workflow (never run), backup and restore (`pg_dump` unavailable here), real Vercel, Neon, Resend, Google sign-in and live Turnstile.
- Behaviour to know: `/api/health` reports the database only. A production build with a bad environment (for example `EMAIL_MODE=log`) still boots and serves static pages, while the lead API and `/api/health` return 503. Smoke-test the lead API after every deploy.

### Owner decisions still open

These come from the README, CHANGELOG, docs and code comments. None is approved yet.

1. **`budget_range` bands.** The GHS bands on the lead form are provisional (`src/modules/leads/types.ts`, CHANGELOG 0.4.0 and 0.1.0).
2. **Ghana phone normalization.** A national number of `0` plus 9 digits becomes `+233...`; `00` becomes `+`; other numbers must already be E.164 (`src/modules/leads/schema.ts`). Confirm this matches how leads write numbers.
3. **Privacy and terms.** Both pages are draft and noindex until the founder approves the text. The accepted privacy version is `v1` (`ACCEPTED_PRIVACY_VERSIONS`) and a `terms_version` setting exists in the catalog settings. Approve the text and the version label.
4. **Retention periods.** `docs/04-security-and-operations.md` proposes 12 months from last contact for unqualified or inactive leads and 7 days or less for rate-limit keys. These are proposals to validate with legal advice, not implemented purges.
5. **Brand teal.** The UI token is `#087A76` (contrast-corrected in 0.10.0); the logo files keep `#087D79`. Decide whether the logo should be updated to match.
6. **Honeypot name.** The form field is `fld_q7` and the API field stays `honeypot` (0.10.0). Confirm or rename.
7. **HSTS.** `max-age=31536000` only, without `includeSubDomains` or `preload`, until the founder decides about subdomains.
8. **Lead rate limit and admin limits.** Public leads: 5 per 15 minutes per source. Admin: 120 mutations and 10 exports per minute per staff user. Confirm these values.
9. **Better Auth rate limiting.** It is in memory per instance; the recommended mitigation is a Vercel Firewall rule on `/api/auth/*`.
10. **`embedded-postgres` beta.** The test-only devDependency is published only with a beta tag and needs owner approval to stay.
11. **Recovery targets.** Proposed RPO 24 h and RTO 4 h, and the Neon plan and backup retention, are unconfirmed.
12. **Provider and plan choices.** Vercel commercial plan and spend limits, Neon region (Ghana data transfer review), Resend verified sending domain, Cloudflare Turnstile production keys, domain (`keryxads.com` is only a proposal) and canonical www or apex.
13. **Business facts.** Verified contact email, WhatsApp number and privacy contact, business registration details and DPC registration. No placeholder contact is shown until confirmed.
14. **Gates.** `ENABLE_PUBLIC_LEADS` and `ENABLE_PUBLIC_INVENTORY` stay false until the founder approves; a deliberate synthetic-only test of leads in preview is the only exception.

## Release B status

Version 0.12.0 adds only the Release B database foundation (tasks B0 and B1): additive migrations `0002` and `0003`, Drizzle schema files (`src/db/schema/{tenancy,inventory,commercial,delivery}.ts`), and database integration tests. **Nothing in Release B is user-facing or enabled.** There is no advertiser portal, quote, booking or reservation code, route or page, and `ENABLE_PILOT_PORTAL` is still `false`; `src/lib/env.ts` rejects `true`. Release A behavior is unchanged.

- The database arbitrates availability: an exclusion constraint on `reservation` stops two active (HELD or COMMITTED) reservations from overlapping on one inventory unit, with `[start, end)` whole-day ranges. It needs the `btree_gist` extension, verified on the embedded PostgreSQL used by tests only. Verify it on Neon before deploying Release B.
- Decisions and open owner items: `docs/adr/0004` to `0006` and `docs/release-b-readiness.md`. B0 (founder readiness) stays open; B1 is done at the schema level.
- `pnpm db:rehearse` covers the upgrade from the v0.11.0 schema (migrations 0000 and 0001) to the Release B migrations with data preserved.

### B11 pilot QA and status summary (0.21.0)

**Release B exists, is gated behind `ENABLE_PILOT_PORTAL` (rejected in production), and is not verified in a deployed environment.** It was tested only on synthetic fixtures in disposable databases with test adapters: a full browser journey from enquiry to host statement, an authorization matrix over every Release B route, tenant isolation, file security, escaping, concurrency on PostgreSQL 17 and 18, and a migration upgrade rehearsal. Results and what was not verified are in `docs/release-b-verification.md`; the security matrix and the 37-row known-gap triage are in `docs/release-b-security-qa.md`; retention proposals are in `docs/release-b-retention.md`; preview staging steps and the founder sign-off checklist are in `docs/preview-runbook.md` section 13. Decisions: `docs/adr/0014`.

- Small fixes: single-use upload completion, optional maker-checker flags (`PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF`, `CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF`), a typed "renewal already open" answer, a cancelled-booking refund reminder, acknowledgement of REPORTED payments before approving a statement, and a required `RATE_LIMIT_HMAC_SECRET` in preview when the portal is on.
- Still required before production: B8 and B12 (real CMS, hardware and field acceptance, both unticked), legal, tax and insurance approvals, a real Blob adapter and scanner (neither is built), real Google sign-in, Neon `btree_gist` verification, cron scheduling (no `vercel.json`) and a cleanup job for rate limit and idempotency rows.
- Staging and founder sign-off are pending. Nothing has been deployed.

### B2 portal access (0.13.0)

Invite-only advertiser access exists behind `ENABLE_PILOT_PORTAL`, which `src/lib/env.ts` accepts only when `APP_ENV` is development, test or preview (production still rejects `true`). With the flag off, every portal page and API answers 404 before reading anything.

- Staff create organizations and invitations at `/admin/organizations`. **Token delivery is manual:** the invite form shows the one-time link once and staff send it themselves. Keryx sends no email for it.
- The invitee opens the link (the token is in the URL fragment), signs in with the Google account whose verified email matches, and accepts. `/portal` then shows the organization, the role and an honest empty state. There are no campaigns, bookings or uploads yet.
- Not verified: live Google sign-in for advertisers. Tests use seeded sessions (`APP_ENV=test`).
- Not built: linking a lead to an organization (the `lead` table has no organization column) and suspending an organization.
- Decisions: `docs/adr/0007`, `docs/release-b-readiness.md`. Screenshots: `docs/screenshots/portal-*` and `admin-organization*`.

### B3 capacity editor (0.14.0)

Staff convert an eligible placement into its unit set at `/admin/inventory` (list) and `/admin/inventory/[placementId]` (editor), behind the same `ENABLE_PILOT_PORTAL` flag. With the flag off, the pages, actions and API answer 404 before reading anything, and the nav hides "Inventory".

- A wall gets one unit (`WALL-1`). A screen gets the approved number of paid units and host reserved units (never sellable). Counts and first and last active days are typed in by staff, with an explicit "open ended" choice for dates. Nothing is defaulted. The "8 paid and 2 host, 100 second loop" figure appears only as labelled illustrative help text.
- New units need the commitment gate (published, READY, every approval verified and in date). A placement that fails it shows the missing items with a link to its site. Reductions are allowed but refused while an active reservation would be affected (service check plus a database trigger from migration `0004`). Approvals expiring within 30 days are called out.
- API: `GET /api/v1/admin/inventory[?placementId=]`, `POST /api/v1/admin/placements/[id]/units` (set capacity, `expectedVersion` is the placement version), `PATCH /api/v1/admin/units/[id]` (unit version). Public catalog DTOs and seeds are unchanged; units are never public.
- Screenshots: `docs/screenshots/inventory-*`.

### B4 quote and reservation engine (0.15.0)

Staff create quotes, hold inventory, record written acceptance and confirm a booking at `/admin/quotes`, `/admin/quotes/new` and `/admin/quotes/[id]`, behind `ENABLE_PILOT_PORTAL` (pages, server actions, API and the cron route answer 404 with the flag off; the "Quotes" nav entry appears only with the flag on).

- Prices are typed by the founder per quote line, in whole pesewas (GHS). There are no default rates and tax is a typed amount and label, never calculated. A sent quote is frozen; changes are a new revision.
- A line with no placement, or with a placement that is not eligible, makes the quote conditional ("subject to approvals and site availability"). A conditional quote cannot be held or confirmed.
- Hold: one transaction for all lines, locking unit rows in a fixed order, with an explicit UTC expiry (48 hours unless the founder sets another value). The database exclusion constraint is the final arbiter; any conflict rolls the whole hold back and returns `AVAILABILITY_CONFLICT`. Confirm needs written acceptance details and an unexpired hold, turns the hold into COMMITTED rows and creates exactly one booking. No invoice or payment request is created (B5). Booking cancellation is B5.
- Expiry runs on read and write, from an admin "Expire due holds" action and from the optional `GET /api/cron/expire-holds` route (needs `CRON_SECRET`, not scheduled in `vercel.json`).
- Decisions: `docs/adr/0008`. Screenshots (synthetic fixtures in a disposable database): `docs/screenshots/admin-quote*`.
### B5 booking and invoice admin (0.16.0)

Staff manage bookings at `/admin/bookings` and `/admin/bookings/[id]`, and incidents at `/admin/incidents`, behind `ENABLE_PILOT_PORTAL` (pages, server actions and API answer 404 with the flag off; the "Bookings" and "Incidents" nav entries appear only with the flag on).

- Confirming a quote now creates the booking and exactly one invoice in one transaction, with totals and tax labels copied from the accepted quote.
- No payment provider and no money movement. An admin records a reported payment, then verifies it in a separate step with a confirmation box and a cleared-funds evidence reference. A screenshot never verifies. Payment status (unpaid, partly paid, paid, refunded) is derived from verified payments minus refunds and credits.
- Scheduling is blocked until the invoice is fully paid, creative is approved, the placement is eligible with no open incident, and schedule readiness is recorded. Since 0.19.0 that gate passes with a published delivery report, and an admin can still record an audited manual exception with a reason. The creative gate is real since 0.17.0 (see B6). Going live needs an explicit activation confirmation. Cancellation releases only future dates.
- The Operations section of the overview shows payments awaiting verification and open incidents. Holds due and approvals expiring are not counted yet.
- Decisions: `docs/adr/0009`. Screenshots (synthetic fixtures in a disposable database): `docs/screenshots/admin-booking*`, `admin-bookings-*`, `admin-incidents-*`.

### B7 portal pages (0.18.0)

Behind `ENABLE_PILOT_PORTAL`. Invited members see `/portal` (their organization's campaigns with status chips) and `/portal/bookings/[id]` with Overview, Creative, Delivery and Invoice tabs: derived status, blockers in plain language, a timeline of recorded milestones, payment status from verified payments only, creative versions with any rejection reason, and an upload form (JPEG or PNG, ADVERTISER_ADMIN only, disabled with "Uploads are not enabled yet." when storage is off). The Delivery tab shows published delivery reports since 0.19.0 (before that it was an empty state). An ADVERTISER_ADMIN can request a renewal for a LIVE or COMPLETED booking, which creates a lead (migration 0010), never a booking. Users with several organizations pick one, validated server-side. No payment button.

### B9 delivery evidence, screen log import and reports (0.19.0)

Behind `ENABLE_PILOT_PORTAL`. Staff record dated wall evidence (JPEG or PNG, reviewed, final once accepted or rejected), import a screen log at `/admin/delivery` (dry run, then apply with a preview token; validated, deduplicated, rejected rows listed by reason; coverage and gaps declared by the admin), map devices and vendor creative ids by hand, then draft and publish an immutable report from `/admin/bookings/[id]`. Members see published reports on the portal Delivery tab with status and basis for each figure and an HTML or CSV download. Missing logs show "Delivery count unavailable", never 0, and there are no viewer, impression or sales figures. LIVE to COMPLETED needs a published report or an audited exception. Migration 0011, ADR `docs/adr/0012`. **Only synthetic fixtures were used: no authorized real log sample exists (deferred to B8 and B12), and no CMS is chosen.** B8 is not complete; its templates are in `docs/pilot/`.

**Not verified:** live Google sign-in, real Vercel Blob upload (no adapter), real malware scanning. Decisions: `docs/adr/0011`. Screenshots (synthetic): `docs/screenshots/portal-*`.

### B10 host statements and renewal quotes (0.20.0)

Behind `ENABLE_PILOT_PORTAL`. Staff record a host agreement per site at `/admin/settlements/agreements/[siteId]` (share in basis points from the signed agreement, **no default**), then create a monthly statement at `/admin/settlements/new`. The statement counts verified screen receipts attributed by verified date, net of refunds and credits, excluding tax, production and wall placements, with a reconciliation block and read-only delivery report status. A draft is recomputable. An admin approves a finished month (inputs frozen by a database trigger) and records a manual payout. HTML and CSV downloads are for the founder to send by hand. **Nothing is transferred by the system, hosts have no login, and no email goes to hosts.** Renewal leads show their booking on the lead and booking pages, and "Start renewal quote" creates an empty draft quote (no price copy, no hold). Migration 0012, ADR `docs/adr/0013`. Only synthetic fixtures were used. Screenshots: `docs/screenshots/settlements-*`.

### B6 creative secure storage (0.17.0)

Behind `ENABLE_PILOT_PORTAL` and `CREATIVE_STORAGE_MODE` (`off` by default; `test` only in development and test; `vercel-blob` for production). Portal members request a short-lived scoped token and upload JPEG or PNG (up to 10 MB) directly to private storage. Completion verifies magic bytes, real dimensions and SHA-256, then quarantines and scans. Nothing is downloadable until VERIFIED, and without a scanner an admin must release an asset with an audited reason. Staff review at `/admin/creatives` (rights, clearance reference, approve or reject). The B5 creative gate now needs an approved, verified creative for every line, and the manual creative record is disabled when storage is on. MP4 and SVG are refused.

**Not verified:** real Vercel Blob (no adapter written, `vercel-blob` mode answers 503), real malware scanning, and the 14-day quarantine retention default (awaiting founder approval). Tests use the in-memory adapter only. Decisions: `docs/adr/0010`. Screenshots (synthetic): `docs/screenshots/admin-creatives-*`, `admin-booking-creative-*`.
