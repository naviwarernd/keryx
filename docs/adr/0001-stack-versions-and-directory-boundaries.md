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

### Deferred packages
Drizzle ORM and drizzle-kit, Better Auth, pg and Playwright are not installed in Task 1. Latest versions seen: drizzle-orm 0.45.4, drizzle-kit 0.31.11, better-auth 1.7.31, pg 8.23.1, @playwright/test 1.66.1. Check their peer ranges against the pinned TypeScript, Next and Node versions when the tasks that need them start. Next 16.5.3 lists `@playwright/test ^1.51.1` as an optional peer, which is compatible.

## Directory boundaries
Follows `.kiro/steering/structure.md`. Only directories with real content are created.
- `src/app`: routes, layout, `globals.css`. Route handlers stay thin and call domain services.
- `src/components`: shared accessible UI (created when first needed).
- `src/modules/<capability>`: domain code per capability (identity, leads, catalog, content, notifications, audit in Release A). Each owns its tables and operations. Modules do not import another module's repository internals. Release B modules are not created until approved.
- `src/lib`: cross-cutting wiring. Now: `env.ts` (server-only), `public-env.ts` (client-safe), `adapters.ts`.
- `src/db`, `drizzle/`: added in Task 2.
- `tests/e2e`, `tests/integration`: added with the first test of each kind. Unit tests are colocated as `*.test.ts`.
- `public/brand`, `public/icons`, `docs`, `.kiro`: provided assets and specs, unchanged.

## Environment and flag policy
- `src/lib/env.ts` imports `server-only`, parses lazily with `getEnv()`, and caches the result. Importing it or running `next build` needs no variables.
- `APP_ENV` (development, preview, production, test), not `NODE_ENV`, selects the deployment mode. The layout emits `noindex, nofollow` unless `APP_ENV=production`.
- `ENABLE_PUBLIC_LEADS`, `ENABLE_PUBLIC_INVENTORY` and `ENABLE_PILOT_PORTAL` are true only for the exact string `true`. `ENABLE_PILOT_PORTAL=true` is rejected in Release A.
- Production requires https `APP_URL` and `NEXT_PUBLIC_SITE_URL`, forbids `EMAIL_MODE=log`, and forbids Cloudflare Turnstile dummy keys (`1x`, `2x`, `3x` prefixes). `src/lib/adapters.ts` throws if a test adapter is selected in production.
- `ENABLE_PUBLIC_LEADS=true` requires `DATABASE_URL`, both Turnstile keys, a 32+ character `RATE_LIMIT_HMAC_SECRET` that differs from `BETTER_AUTH_SECRET`, and Resend settings when `EMAIL_MODE=resend`.
- Validation errors name variables and rules, never values.
- `src/lib/public-env.ts` reads only `NEXT_PUBLIC_*` variables. A test asserts it never names a server secret.
