# Vercel deployment, quality and operational runbook

## Stack decisions and why
| Layer | Chosen for A | Rationale / later |
|---|---|---|
| App | Next.js App Router, strict TypeScript, React, Tailwind CSS, accessible shadcn/ui-style primitives | one frontend + backend, excellent crawlable pages, keep UI original. Node.js 22 LTS target if supported by selected versions; confirm current Vercel runtime. |
| DB | Neon PostgreSQL, Drizzle ORM + reviewed SQL migrations, node-postgres transaction-capable pooled connection | relational data, strong DB constraints for booking; keep PostgreSQL standard. Neon external integration, not retired Vercel Postgres. Drizzle raw SQL for exclusion. |
| Identity | Better Auth stable + Google OAuth + DB sessions | server-side policy, no custom passwords; owner bootstrapped; invite-only portal B. Validate stable adapter and installed package docs. |
| Email | Resend transactional + durable outbox | owner notifications, retries. No bulk email, no secrets client-side. |
| Bot | Cloudflare Turnstile server verification + DB rate limit | spam prevention, no Redis for small scale. |
| Media | approved static brand/photos A; Vercel Blob private in B | separate public/private store; direct browser upload avoiding function size limits, permission check. |
| Tests | Vitest, real PostgreSQL integration (Docker locally or disposable branch), Playwright, axe | verify correctness, security, accessible UX. |
| Deploy | GitHub private -> Vercel previews/production; CI GitHub Actions, Vercel env | review preview and migrations; domain after confirmed purchase. |
| Telemetry | structured redacted logs, health checks, optionally Vercel Web Analytics / Search Console after privacy approval | no PII tracking; measure latency/errors/qualified leads. |
No NestJS service, monorepo tooling, Redis, Kubernetes, Docker runtime on Vercel, queues or custom CMS until measurable need. Use local Docker ONLY as optional disposable Postgres test dependency. Keep one deployable. No persistent in-memory/background task, disk storage or long-running screen loop. Vercel requests finite; separate player/hardware operation and future worker as needed. 
   
## Implementation environment
Use stable compatible versions verified at implementation; pin exact package versions and lockfile (pnpm), specify engines/node version. Next.js uses App Router route handlers, server actions optional as UI adapters but same service policy; Node runtime in DB/auth routes. Build scripts (Kiro implement):
```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm test:e2e
pnpm build
pnpm db:generate    # review generated migrations, no auto prod schema push
pnpm db:migrate     # explicitly target intended DATABASE_MIGRATION_URL
pnpm db:seed        # dev/preview only, synthetic
pnpm admin:bootstrap --user-id <verified-auth-user-id>  # owner-only CLI, document exact syntax
pnpm dev
```
Create script commands as part of handoff, not assume already installed. Provide .env.example plus local run instructions. Use small pooled DB connection limit, direct URL for migrations, application DB role with least privilege separate from migrator if available; test real interactive transactions under provider pooling. Keep migrations backward-compatible additive before app rollout; no schema push in request handlers or every Vercel build. Never run destructive prod migration without backup/operator approval. Handle module initialization so build doesn't require production secrets or fetch private data in static generation. Separate test fixtures from actual catalog.

## Environment configuration
| Variable | Purpose | Production |
|---|---|---|
| APP_ENV, APP_URL, NEXT_PUBLIC_SITE_URL | deployment mode, authoritative trusted origin, canonical SEO | production, real https origin only |
| DATABASE_URL | pooled Postgres runtime | secret; production DB only |
| DATABASE_MIGRATION_URL | direct migration connection | separate limited use, secret, CI/operator only |
| BETTER_AUTH_SECRET, BETTER_AUTH_URL | random auth key (strong) and verified callback origin | secret + actual origin |
| GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET | approved OAuth app | secret credentials in server env; configure separate preview/staging callback if using live auth; verified identity gate |
| EMAIL_MODE, RESEND_API_KEY, EMAIL_FROM, LEAD_NOTIFICATION_TO | email provider, verified sending domain, founder inbox | real only after signed setup; dev/preview log/test adapter, not live |
| ENABLE_PUBLIC_LEADS | safety feature gate | false until legal/privacy and business check, then explicitly true |
| ENABLE_PUBLIC_INVENTORY | gate real catalog | false until approved catalog, explicit readiness per record always |
| ENABLE_PILOT_PORTAL | Release B gate | false for A; server restrict B endpoints |
| TURNSTILE_SECRET_KEY, NEXT_PUBLIC_TURNSTILE_SITE_KEY | captcha verification/key | only actual allowed production domain; test keys local |
| RATE_LIMIT_HMAC_SECRET | distinct random secret for rate key | secret |
| CRON_SECRET | optional bounded outbox cron | strong random secret; unset disables job |
| NEXT_PUBLIC_WHATSAPP_NUMBER, NEXT_PUBLIC_CONTACT_EMAIL | business-confirmed public contact | optional confirmed values only; no placeholder shown |
| BLOB_STORE_ID, BLOB_READ_WRITE_TOKEN, BLOB_WEBHOOK_PUBLIC_KEY | B private object store and official upload callbacks | no A need; platform-linked OIDC where supported, signing token server only |
Env parser fails closed for missing production fields when feature enabled; optional flags default false. Do not use NODE_ENV alone to distinguish Vercel preview (both can be production mode); check APP_ENV and deployment context. Ensure preview and production environment variables and OAuth redirect URIs intentionally separate. Do not expose DB/auth/email keys in NEXT_PUBLIC, README, screenshots, prompts, build logs or browser bundle.

## Deploy sequence
1. Founder creates private GitHub repo, branch rules and MFA. Unzip handoff to root, implement A spec; no secrets committed. Test locally with synthetic fixtures and disposable DB; verify auth with separate development OAuth config if needed.
2. Create Vercel project connected to repo. **Commercial website:** Vercel's Hobby terms limit it to personal/non-commercial projects. Use an eligible paid plan such as Pro for live Keryx business lead generator; confirm costs and spend settings before enabling. A private noncommercial prototype only if consistent with terms; no assumption that Hobby may be used for public sales. No subscription change made here.
3. Provision Neon via Marketplace or direct. Separate production and preview/demo DB branches/projects with independent roles and no production data copy into preview. Choose region considering DB/functions latency and Ghana privacy/transfer requirements. Set environment variables per Production/Preview/Development (per-branch if necessary). Migrate preview using explicit direct URL; seed synthetic only, test migrations from empty. Vercel external Postgres integration may inject variables; map to agreed env names. Set Vercel Protection / equivalent authentication for preview plus noindex; disable actual intake/provider email. To exercise forms, enable an explicitly synthetic-only intake configuration within protected preview, separated database and test CAPTCHA adapter; do not invite real prospects to submit. Production must reject test adapters.
4. Verify Google OAuth provider app, approved redirect URLs and verified email handling for stable staging/production origin; configure Resend verified domain and DNS (SPF/DKIM; DMARC policy owner-approved); configure Turnstile allowed origins. Avoid wildcard callback origins and unreviewed provider permissions. Test each with non-production accounts/test addresses.
5. Vercel build command pnpm build; install uses lockfile; configure Node runtime supported by chosen stack. CI lint/typecheck/unit/integration/build; Playwright on protected staging with authorized test account, no production keys. Review preview including screenshots/mobile/keyboard and prod-safe no fake content; run smoke tests.
6. On founder approval: buy/verify intended domain (keryxads.com proposed only), link to Vercel, configure DNS exactly per dashboard, HTTPS, www vs apex canonical redirect, SITE_URL and OAuth callbacks. Keep DNS/email records independent. Don't change a domain or DNS without authorization. Confirm DPC registration/privacy/processor review, BOP/company identity/details, verified business contact, site-specific approvals separately. Configure production DB backup/recovery, migrate using reviewed direct connection before compatible app deploy. Keep flags false until approved. Deploy main; verify public pages and noindex/robots correctness; then enable real intake explicitly and smoke-test authorized sample; audit/delete test record per policy. Public business marketing can show coming soon; do not enable public inventory for unapproved placements.
7. Monitor first 48h, check error rates and outbox, respond to qualified leads. If serious failure disable intake flags, revert last deployment or roll forward with compatible migrations, reconcile lead rows; do not delete DB or restore blindly. Restore DB only after explicit owner decision and known data loss window. Record release/rollback.

## Cost controls (planning, no purchase approval)
Vercel [pricing](https://vercel.com/pricing) currently lists Pro US$20/month with included usage credit; actual billing, additional usage, taxes and FX must be confirmed. [Vercel terms](https://vercel.com/legal/terms) govern Hobby's noncommercial limitation. Budget placeholder, USD/month excluding domain, taxes, labour, hardware/CMS: Vercel base $20 + Neon usage/provider plan $0–25 allowance + transactional email $0–20 allowance + monitoring/storage $0–10 allowance = $20–75/month early low traffic, not quotes or caps. Confirm current free-tier business eligibility, quotas, backups and billing per provider; paid tiers may be needed earlier. B adds media storage/egress and chosen CMS fees/devices separately. Domain/email business workspace separate. Start with spend notifications and conservative caps where supported, DB/storage usage alerts, no large uploads or AI models in Release A, optimize image sizes and avoid repeated polling. No payment processing fees or managed online ad budget in A. Usage spikes may incur charges beyond included credit. Check spend weekly.

## Backup/ops
- Neon provider backup/restore capability and retention vary by plan; verify committed recovery point and choose plan. Before enabling real leads take encrypted export/restore into isolated DB; test quarterly or before schema changes; do not copy PII to preview. Proposed RPO 24h, RTO 4h during founder support hours until measured/vendor plan verified, not contractual SLA. Daily owner review lead queue, retry notifications, check failed forms and public readiness; weekly DB backups/retention/spend and security updates; renewal review when B.
- Outbox pending > 30 min operational alert manual view; bounded cron optional based on plan, use UTC schedule and authenticated bearer, lease/timeout and retries; never run duplicate long tasks. Use safe event IDs and error code logs, no email/phone/brief.
- Metrics: valid accepted lead, qualified conversion, quote→paid (B), uptime/coverage evidence separately; 5xx rate, p95 route latency and outbox failures (no PII). Error budget: proposed 99% public HTTP availability monthly target (not guarantee), API p95 <1s excluding external captcha/provider on warm low load; record baseline, not fake number. On outage maintain status/temporary message not false submit. 
   
## Quality gates and QA matrix
| Acceptance | Test cases | Release |
|---|---|---|
| Brand and mobile | page screenshots 360, 768, 1440, 320 overflow; original SVG, correct copy; keyboard nav/forms/focus, axe critical none | A |
| Honest empty catalog | no records => coming soon; draft/expired/paused excluded; valid approved listing and rate flag only; stale request rejected | A |
| Lead validation | advertiser/partner valid, missing contact/privacy, malformed dates, invalid enum/size, CAPTCHA error; no PII logs, gated 503 | A |
| Idempotency and durability | concurrent same key, retry after timeout, mismatch 409; real DB one row + outbox, email failure not false booking, retry dedup | A |
| Auth | anonymous, ordinary signed-in, disabled staff, cross-origin direct API, CSRF, direct lead ID; only owner can export/publish | A |
| Admin workflows | transitions/stale version, follow-up, append note, filtering/pagination, CSV injection, invalid publish/approval expiry, audit | A |
| Discovery & accessibility | canonical/prod sitemap only verified; staging/private noindex + real auth; OG alt text, consent, accessible errors, WCAG 2.2 AA target | A |
| Deployment | clean install, lint, typecheck, real migration from empty and upgrade from A, unit/integration/Playwright/build, separate secrets/DB, restore/rollback rehearsal | A+B |
| Reservation | 2 concurrent wall overlaps exactly 1; 8 screen slots max, host excluded, adjacent ranges, expiry release, multi-line rollback, repeated confirm unique booking | B |
| Activation | incomplete rights, partial payment, rejected creative, invalid date/device block; validated record permits scheduled; actual activation only | B |
| Tenant security | user A vs B every query, assets, export; revoked invite/member, expired link, viewer denied upload, no unauth download | B |
| Storage | wrong mime spoof/big file/foreign path/token expiry/quarantine, reject unverified download; safe inspected types | B |
| Delivery | duplicated/unknown play/creative/date rejected; offline logs missing => unknown, actual wall photos; no play->viewer inference, totals/coverage reviewed, credits | B |
| Field acceptance | real authorized pilot test: wall inspection and/or chosen CMS playback, offline/restart, emergency withdrawal, evidence/receipt/report, host statement manually reviewed; only if hardware/site ready | B |

Kiro must produce real test evidence; no "tests pass" claims without running. Vitest unit (domain rules, normalization), real Postgres integration (migrations, concurrency, auth scope), Playwright E2E (critical journeys); mock external providers with deterministic test adapters only. Test failure states. Lighthouse mobile lab targets on typical public page: performance >=90 where practical, accessibility >=95, LCP <=2.5s, CLS <=0.1; use field INP <=200ms once data sufficient. These are quality targets, not verified results. Inspect actual devices/network and improve. Security checks: dependency audit, secret scan, no real customer data in git, check client bundle env exposure; assess vulnerabilities promptly. Review the owner approved copy before deploy. 

Sources checked 19 Dec 2026: [Vercel for Next.js](https://vercel.com/docs/frameworks/full-stack/nextjs), [environment variables](https://vercel.com/docs/environment-variables), [external Postgres](https://vercel.com/docs/postgres), [Vercel limits](https://vercel.com/docs/limits), [Drizzle Neon](https://orm.drizzle.team/docs/connect-neon), [Better Auth Next.js](https://better-auth.com/docs/integrations/next), [Vercel Blob client upload](https://vercel.com/docs/vercel-blob/client-upload), [Vercel Blob private security](https://vercel.com/docs/vercel-blob/security), [Kiro specs](https://kiro.dev/docs/specs/), [Kiro steering](https://kiro.dev/docs/steering/). Check current stable versions, terms and quotas again at implementation.

## Accessibility and performance results (Task 10)

**Accessibility.** axe (WCAG 2.0/2.1/2.2 A and AA tags) runs over every public route with leads off (`tests/e2e/public.spec.ts`) and on (`tests/e2e/leads/a11y.spec.ts`, including `/login`), the form error states, the catalog pages, and every admin page (overview, leads, lead detail, outbox, locations, location editor, settings). Result: zero serious or critical violations. Keyboard coverage (`tests/e2e/keyboard.spec.ts`, `tests/e2e/leads/a11y.spec.ts`): skip link is the first tab stop and focuses `main`; mobile menu opens by keyboard, Escape closes it and returns focus to the toggle; the advertiser form is completed and submitted by keyboard alone; the honeypot is skipped by Tab. The header is not sticky, so focused elements cannot be hidden by it. Reduced motion is honoured in `globals.css`. Block-level controls are at least 24px (WCAG 2.2 SC 2.5.8) and primary controls use a 48px minimum.

**Contrast** (`src/lib/contrast.test.ts` reads `public/brand/brand.css`): deep teal on cream measured 4.49:1, below 4.5:1 for small text. The token was changed from `#087D79` to `#087A76`: teal on cream 4.67:1, white on teal 5.18:1, midnight on cream above 7:1, turquoise on midnight above 3:1. Gold is used only for decorative accents and never for text. Logo SVG files are unchanged.

**Performance.** Logos are SVG served as is (`unoptimized`, no re-encoding). The only raster in page content is the operator-supplied placement photo, kept as a plain `<img>` with `loading="lazy"` and `decoding="async"` because its dimensions are not stored; `next/image` would also rewrite the URL. Fonts are self-hosted variable woff2 through `next/font/local` with `display: "swap"` and Next's automatic preload. Build output of this branch (`.next/static`, measured from the files): 14 JS chunks, 779,834 bytes raw and 241,899 bytes gzip in total (largest chunk 234,543 raw, 73,445 gzip), one CSS file of 25,339 bytes. These are the sum of all chunks, not what a single page downloads. Next.js 16 no longer prints per-route sizes in `next build`.

Client components (`"use client"`): `SiteHeader` (mobile menu), `LeadForm`, `Turnstile`, `SignInButton`, `SignOutButton`, `AdminNav`, and the `error` and `global-error` boundaries. Everything else is a server component.

**Lighthouse: not run.** It is not a project dependency and no Lighthouse run was possible in this environment, so no scores are claimed. The targets above remain targets.

**Screenshots.** `docs/screenshots/not-found-{360,1440}.png` (a real unknown route) and `error-global-{360,1440}.png` (the root `global-error` page, reached by truncating one client-side RSC response in `tests/e2e/screenshots.spec.ts`; no test-only route exists in the app). The segment-level `error.tsx` is not shown separately.

## Preview readiness (Task 11, repository side)

Founder steps are in `docs/preview-runbook.md`; the evidence log is `docs/release-a-verification.md`.

Nothing here deploys anything. These are the repository controls the founder relies on when creating the preview and production environments.

### Environment templates

`.env.example` (local), `.env.preview.example` and `.env.production.example` hold names only, never values. `src/lib/env-example.test.ts` fails when `.env.example` and the `src/lib/env.ts` contract drift apart, and when a template contains an unknown name. Script-only variables (`SEED_CONFIRM_SYNTHETIC`, `SEED_DATABASE_LABEL`) and the test-only `TEST_DATABASE_URL` are listed explicitly in that test.

Rules enforced at startup by `src/lib/env.ts`:

- `APP_ENV=preview` accepts `EMAIL_MODE=log`, Turnstile test keys and http origins, and rejects `EMAIL_MODE=resend`. Previews never deliver live email.
- `APP_ENV=production` rejects `EMAIL_MODE=log`, Turnstile test keys and non-https origins.
- `ENABLE_PILOT_PORTAL=true` is allowed in development, test and preview only and is rejected in production until B12 and founder approval (ADR 0007).

### Seeding

- `pnpm db:seed` refuses unless `APP_ENV=development`.
- `pnpm db:seed:preview` writes the same synthetic data, and refuses unless all of these hold: `APP_ENV=preview`, `SEED_CONFIRM_SYNTHETIC=yes`, and `--database-label=<name>` (or `SEED_DATABASE_LABEL`) equal to the database name or host in `DATABASE_URL`. The database name must contain `preview`, `test` or `dev`, and neither the name, host nor label may contain `prod`. Refusals never print the connection string.

### Health endpoint

`GET /api/health` needs no login and returns `{ "status": "ok" | "degraded", "version", "appEnv", "db" }` with `Cache-Control: no-store` and `X-Robots-Tag: noindex, nofollow`. The database check is `SELECT 1` with a 2 second timeout. When it fails the status is 503 and `degraded`, with no error detail. The route is not in the sitemap, and robots.txt disallows `/api`.

### Admin rate limits

Admin mutations (POST, PATCH, PUT, DELETE) are limited to 120 per minute and lead exports to 10 per minute, per staff user, using the `rate_limit_window` table keyed by an HMAC of the staff user id (`RATE_LIMIT_HMAC_SECRET`). A limited request gets 429, `Retry-After` and the usual error envelope (`RATE_LIMITED`). When `RATE_LIMIT_HMAC_SECRET` is unset (local development), admin limiting is skipped; the secret is required whenever `ENABLE_PUBLIC_LEADS=true`, so production with leads on is always limited. Set it in every environment that serves staff.

### Least-privilege runtime role

Run the application as a role that cannot change the schema or the append-only triggers. Migrations run as a separate owner role through `DATABASE_MIGRATION_URL`. Recommended grants for the application role (replace `keryx_app`; set the password in the provider, not in the repository):

```sql
CREATE ROLE keryx_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO keryx_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO keryx_app;
-- Release B (migrations 0002 and 0003) adds 18 tables, 0006 adds payment_adjustment, and 0007 adds booking_schedule, booking_gate_record, booking_activation and booking_cancellation (plus the incident.resolved_by column). Migration 0008 (B6) adds columns to `file_asset` and `creative_version` only, so no new GRANT is needed, but the runtime role must keep DELETE on `file_asset` (the creative purge hard-deletes failed uploads). Run the GRANT above again after applying them.
-- Migration 0010 (B7) adds two columns to `lead` only, so no new GRANT is needed.
-- Migration 0011 (B9) adds four tables (ingestion_batch, delivery_coverage, delivery_device_map, delivery_creative_map) and two columns on evidence: run the GRANT above again. The runtime role needs only SELECT, INSERT, UPDATE and DELETE; the append-only and final-state triggers (ingestion batches, coverage, mappings, evidence once accepted or rejected, published reports) refuse edits and deletes even for it. tests/integration/least-privilege-role.test.ts exercises these write paths as a restricted role.
-- Migration 0012 (B10) adds two tables (host_agreement, settlement_payout) and five columns on settlement: run the GRANT above again. The runtime role needs only SELECT, INSERT, UPDATE and DELETE; host agreements and payout records are append-only, and approved and paid settlements are frozen by trigger even against this role. tests/integration/least-privilege-role.test.ts exercises these write paths as a restricted role.
-- After each migration that adds tables, run the GRANT above again, or set default privileges for the owner role:
-- ALTER DEFAULT PRIVILEGES FOR ROLE <migration_owner> IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO keryx_app;
```

No `TRIGGER`, `TRUNCATE` or ownership means the role cannot drop or disable triggers, truncate, or run DDL. `tests/integration/least-privilege-role.test.ts` proves this against a real PostgreSQL: UPDATE and DELETE on `audit_event` and `lead_note` fail through the triggers, TRUNCATE and DDL are denied, and lead submission and an admin status change plus note work as that role. The same test covers the Release B tables: as that role, reservations, organizations and quotes can be written, the `reservation_active_exclusion` constraint and the immutability triggers on accepted quotes, booking lines and bookings still reject changes, TRUNCATE is denied, and the role cannot drop or disable those triggers or the constraint. For B6 it also covers creative uploads: the scan gate check on `file_asset`, the immutability of `creative_version`, the RESTRICT on deleting an asset in use, and the purge delete of an unreferenced asset all work as that role. `CREATE EXTENSION btree_gist` is run by the migration owner, not the runtime role; on Neon this may need the project owner, so verify it there. Verify the same grants on the real provider before launch (Neon role setup is a founder step).

### Migration and backup rehearsal

`tests/integration/migration-upgrade.test.ts` (part of `pnpm test:integration`) and `pnpm db:rehearse` (needs a throwaway PostgreSQL in `TEST_DATABASE_URL` with a CREATEDB role) run four checks in disposable databases: all migrations on an empty database (including the Release B tables, the `reservation_active_exclusion` constraint and all triggers); the upgrade from 0000 to the latest migration with synthetic rows, asserting rows are preserved and the triggers then block UPDATE and DELETE; the upgrade from the v0.11.0 schema (migrations 0000 and 0001, the Release A release) to the Release B migrations with synthetic rows, asserting rows are preserved, the 27 new tables are empty, and the exclusion constraint and triggers exist; a fifth check then writes synthetic Release B rows beside the Release A rows, confirms the Release A rows are unchanged and that the `btree_gist` exclusion, the quote state machine and lead immutability are enforced (B11); a separate test confirms migrations 0000 and 0001 still equal the `v0.11.0` tag; and, when `pg_dump` and `pg_restore` are available, a dump and restore into a fresh database with matching row counts and triggers. When they are missing the run prints `NOT VERIFIED: pg_dump unavailable`. The embedded PostgreSQL used by the tests ships only `initdb`, `pg_ctl` and `postgres`, so backup and restore is not verified in that setup. Verify it with the provider's point-in-time restore on the real preview database.
