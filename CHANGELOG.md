# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Lead honeypot: a non-string or over-500-character value is no longer coerced to "absent". Any present non-empty value is treated as spam (generic 422, nothing stored). Regression tests added.

### Changed
- Rate limiting buckets IPv6 sources by their /64 prefix so one subscriber cannot rotate addresses to avoid the limit.

### Notes
- Deployment assumption: `x-vercel-forwarded-for` and `x-real-ip` are trusted without a config gate. This is safe only on Vercel, which overwrites them. On any other host a client can rotate them and bypass the rate limit, so deploy on Vercel only or strip both headers at the proxy.
- Rate limit counts every request that reaches it, including 422 validation failures and idempotent replays (5 per 15 minutes). The Task 5 form should expect 429 after repeated corrections.
- For Task 5: Turnstile tokens are single use and are consumed before the database write. After any non-201 response (422 stale placement, 503 database error, 429) the form must reset the Turnstile widget and obtain a fresh token before retrying, keeping the same Idempotency-Key.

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
