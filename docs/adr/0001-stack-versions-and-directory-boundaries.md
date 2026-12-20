# ADR 0001: Stack versions and directory boundaries

Status: accepted (Task 1 bootstrap, Release A)

## Context
Keryx Release A is one deployable Next.js modular monolith on Vercel (Node 22). Versions were verified with `pnpm view` and a real install/build in the bootstrap sandbox (Node v24.24.0, pnpm 12.28.0). All versions are pinned exactly (`.npmrc` has `save-exact=true`) and `pnpm-lock.yaml` is committed. No alpha, beta or rc packages are used.

## Installed versions
| Package | Version | Note |
|---|---|---|
| next | 16.5.3 | App Router, Turbopack build, Node >=20.9 |
| react / react-dom | 19.3.1 | |
| typescript | 5.9.3 | see decision below |
| tailwindcss, @tailwindcss/postcss | 4.3.5 | |
| zod | 4.6.7 | |
| better-auth | 1.7.31 | installed in Task 6, see ADR 0002 |
| server-only | 0.0.1 | |
| eslint | 9.39.5 | see decision below |
| eslint-config-next | 16.5.3 | |
| vitest | 5.1.2 | needs Node ^22.12 or >=24 |
| @types/node | 22.20.8 | matches the Node 22 target |
| @types/react / @types/react-dom | 19.3.4 / 19.3.0 | |
| @fontsource-variable/inter, @fontsource-variable/space-grotesk | 5.3.2 / 5.3.1 | OFL-1.1 self-hosted fonts |

## Decisions
### TypeScript 5.9.3 instead of 7.1.2
TypeScript 7.1.2 was tried first. `tsc --noEmit` and `next build` passed, but `pnpm lint` crashed while loading `eslint-config-next` 16.5.3. Both `eslint-config-next` and `typescript-eslint` 8.76.0 declare the peer range `typescript >=4.8.4 <6.1.0`, so 7.x is unsupported by the lint toolchain. The newest 5.x release (5.9.3) was pinned. Drizzle and Better Auth are not installed in Task 1, so their TypeScript 7 behavior is unverified. Revisit when the lint toolchain supports TypeScript 7.

### ESLint 9.39.5 instead of 10.17.0
`eslint-plugin-react` (used by `eslint-config-next`) declares peers up to `eslint ^9.7`, so ESLint 10 is outside its supported range. 9.39.5 is the maintenance line and pnpm flags it as deprecated. Move to ESLint 10 once the Next config supports it.

### Fonts
`next/font/google` fetches fonts at build time and failed without access to fonts.googleapis.com. Space Grotesk and Inter are loaded with `next/font/local` from pinned Fontsource packages, so builds are reproducible and need no font network access.

### Node 22 target
`engines.node` is `22.x`, `.nvmrc` is `22`, and `@types/node` is the 22 line. The sandbox runs Node 24.24.0. `engine-strict` is not set, so pnpm only warns locally. Vitest 5 supports both 22.12+ and 24. Task 1 checks ran on Node 24 only, so run CI on Node 22.

### Deferred packages (Task 1 state)
Drizzle ORM and drizzle-kit, Better Auth, pg and Playwright were not installed in Task 1. Drizzle and pg were installed in Task 2, see below. Latest versions seen: drizzle-orm 0.45.4, drizzle-kit 0.31.11, better-auth 1.7.31, pg 8.23.1, @playwright/test 1.66.1. Check their peer ranges against the pinned TypeScript, Next and Node versions when the tasks that need them start. Next 16.5.3 lists `@playwright/test ^1.51.1` as an optional peer, which is compatible.

## Directory boundaries
Follows `.kiro/steering/structure.md`. Only directories with real content are created.
- `src/app`: routes, layout, `globals.css`. Route handlers stay thin and call domain services.
- `src/components`: shared accessible UI (created when first needed).
- `src/modules/<capability>`: domain code per capability (identity, leads, catalog, content, notifications, audit in Release A). Each owns its tables and operations. Modules do not import another module's repository internals. Release B modules are not created until approved.
- `src/lib`: cross-cutting wiring. Now: `env.ts` (server-only), `public-env.ts` (client-safe), `adapters.ts`.
- `src/db`: Drizzle schema split by capability (`schema/`), lazy server-only pooled client, `migrate.ts`. `drizzle/`: generated and custom SQL migrations plus `meta`, committed. `scripts/`: `seed.ts` and other tsx-run scripts. Added in Task 2.
- `tests/integration`: real PostgreSQL tests, harness and runner (`run.ts`), excluded from `pnpm test`. `tests/e2e`: added with the first e2e test. Unit tests are colocated as `*.test.ts`.
- `public/brand`, `public/icons`, `docs`, `.kiro`: provided assets and specs, unchanged.

## Environment and flag policy
- `src/lib/env.ts` imports `server-only`, parses lazily with `getEnv()`, and caches the result. Importing it or running `next build` needs no variables.
- `APP_ENV` (development, preview, production, test), not `NODE_ENV`, selects the deployment mode. The layout emits `noindex, nofollow` unless `APP_ENV=production`.
- `ENABLE_PUBLIC_LEADS`, `ENABLE_PUBLIC_INVENTORY` and `ENABLE_PILOT_PORTAL` are true only for the exact string `true`. `ENABLE_PILOT_PORTAL=true` is rejected in Release A.
- Production requires https `APP_URL` and `NEXT_PUBLIC_SITE_URL`, forbids `EMAIL_MODE=log`, and forbids Cloudflare Turnstile dummy keys (`1x`, `2x`, `3x` prefixes). `src/lib/adapters.ts` throws if a test adapter is selected in production.
- `ENABLE_PUBLIC_LEADS=true` requires `DATABASE_URL`, both Turnstile keys, a 32+ character `RATE_LIMIT_HMAC_SECRET` that differs from `BETTER_AUTH_SECRET`, and Resend settings when `EMAIL_MODE=resend`.
- Validation errors name variables and rules, never values.
- `src/lib/public-env.ts` reads only `NEXT_PUBLIC_*` variables. A test asserts it never names a server secret.

## Task 2 additions: database (v0.2.0)
Status: accepted. Versions are pinned exactly.

| Package | Version | Note |
|---|---|---|
| drizzle-orm | 0.45.4 | |
| drizzle-kit | 0.31.11 | dev |
| pg / @types/pg | 8.23.1 / 8.23.1 | node-postgres pool |
| tsx | 4.23.16 | dev, runs TypeScript scripts (package is CJS, Node 22 cannot strip types reliably) |
| embedded-postgres | 18.7.0-beta.19 | dev, test-only, bundles PostgreSQL 18.7 |

### Peer check
better-auth 1.7.31 peers (drizzle-orm ^0.45.2, drizzle-kit >=0.31.4, next ^16, pg ^8) are compatible with the installed versions. Better Auth is installed in Task 6 (ADR 0002). Its schema was generated with `@better-auth/cli` 1.4.21 in a scratch directory (only change: `timestamptz`). Task 6 must recheck against its pinned better-auth version.

### embedded-postgres beta label
`embedded-postgres` is published only with a `-beta` tag, which conflicts with the no-prerelease rule from Task 1. It is used only by the integration test runner, never imported by app code, and its install script is allowed through `pnpm-workspace.yaml` `allowBuilds`. **It needs owner approval.** If rejected, remove it and run integration tests with `TEST_DATABASE_URL` only.

### Decisions
- Enums are `text` with `CHECK`. `budget_range` bands are provisional.
- `readiness_record`: partial unique index on current rows (PENDING, VERIFIED, NOT_REQUIRED); REVOKED and EXPIRED are history.
- Append-only and immutability rules are enforced by database triggers, and tests fail if a trigger is removed.
- Seed runs only when `APP_ENV` is exactly `development`. Preview is refused.
- Root sandboxes cannot run PostgreSQL; `tests/integration/run.ts` re-executes under `unshare`.
- CI (Task 11) should use Node 22 and a PostgreSQL service container with `TEST_DATABASE_URL`. Integration tests have been run only with embedded PostgreSQL on Node 24; the `TEST_DATABASE_URL` path and Node 22 are unverified.

### Connection policy
`DATABASE_URL` is the pooled application URL (small pool, `src/db/client.ts`). `DATABASE_MIGRATION_URL` is a direct, migration-only URL used by `drizzle.config.ts` and the migrate script. Neither is browser exposed or printed.

## Task 3 additions: public site (v0.3.0)

`@playwright/test` 1.66.1 and `@axe-core/playwright` 4.14.1 are pinned exactly as dev dependencies (Next lists `@playwright/test ^1.51.1` as an optional peer). Browsers are not committed; CI installs Chromium.
