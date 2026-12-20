# Release A verification log (v0.11.0, Task 11 repository side)

Date: 2026-12-20 (sandbox clock). Branch `task-11-preview-readiness`. Every result below comes from a command run in this session. Nothing was deployed.

## Environment

| Item | Value |
| --- | --- |
| Node | v24.24.0 (project targets 22.x, so pnpm prints an engines warning) |
| pnpm | 12.28.0 |
| Playwright | 1.66.1, Chromium headless shell via `PLAYWRIGHT_CHROMIUM_EXECUTABLE` |
| PostgreSQL for integration tests | embedded-postgres 18.7.0-beta.19 (throwaway, test only) |

## Commands and results

| Command | Result |
| --- | --- |
| `pnpm lint` | pass (exit 0) |
| `pnpm typecheck` | pass (exit 0) |
| `pnpm test` | 29 files, 295 tests passed |
| `pnpm test:integration` | 17 files, 195 tests passed, exit 0, on 8 consecutive runs after the fix. Before the fix, 4 of 6 runs exited 1 with an unhandled `57P01` pg pool error from `migration-upgrade.test.ts` (all tests still passed). Cause: no `error` listener on scratch-database pools, which receive 57P01 when `DROP DATABASE ... WITH (FORCE)` runs. |
| `pnpm build` | succeeds |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE=<headless shell> pnpm test:e2e` | 129 passed, 34 skipped (screenshot specs that run only with `SCREENSHOTS=1`), 0 failed. Includes the `chromium-production` project and the fail-closed spec. |
| `pnpm security:audit` | no known vulnerabilities (production dependencies) |
| `pnpm security:secrets` | 276 files, 12 patterns (final run after the docs were written), no matches |
| `pnpm db:rehearse` | run against a throwaway embedded PostgreSQL: empty-database migration OK (15 tables, 5 triggers); upgrade 0000 to 0001 with synthetic rows OK (rows preserved, triggers then block UPDATE and DELETE); backup and restore **NOT VERIFIED** |
| Without `TEST_DATABASE_URL` | `pnpm db:rehearse` exits with a clear "TEST_DATABASE_URL is required" message. To run it here a temporary wrapper (deleted afterwards, not committed) started the embedded PostgreSQL and invoked the script. |

## What was NOT verified

- **Node 22.** All local results ran on Node 24.24.0 (engines warning). CI and `.nvmrc` target Node 22.
- **CI.** `.github/workflows/ci.yml` parses as YAML (checked with Ruby) but has never run. Actions are pinned by major tag (`checkout@v4`, `setup-node@v4`, `upload-artifact@v4`) because exact commit SHAs could not be checked offline. The `postgres:17` image tag is also unchecked. On the first CI run, check that a preinstalled `pg_dump` is not older than the `postgres:17` service: `findPgTool` would pick it up and the rehearsal would fail. If so, install `postgresql-client-17` in the workflow.
- **Backup and restore.** `pg_dump` and `pg_restore` are not on PATH and not in the embedded-postgres package (it ships only `initdb`, `pg_ctl` and `postgres`). The dump and restore code path in `scripts/rehearse-migrations.ts` has never executed. Rehearse it with the provider's point-in-time restore (see `docs/preview-runbook.md`, section 11).
- **Real Vercel and Neon.** No project, deployment, database role or Deployment Protection exists. The least-privilege role is proven on local PostgreSQL only.
- **Resend.** Email was only tested against a mocked HTTP layer and the log adapter. Preview rejects `EMAIL_MODE=resend` by design.
- **Google sign-in.** The live OAuth flow was never run. Tests create users and sessions directly in a disposable database.
- **Turnstile live.** Only the offline test adapter and Cloudflare dummy keys were exercised.
- **Lighthouse.** Not run, no scores claimed.
- **Production-mode e2e limits.** The production-mode server runs over http on 127.0.0.1 with no database, so HSTS is asserted as a header only and lead intake is covered with flags off.

## Behaviour worth knowing

- `APP_ENV=production` with `EMAIL_MODE=log` still boots. The environment is parsed lazily, so static pages, `robots.txt`, the sitemap and `/login` return 200 while `/api/health` and the lead API return 503. `/api/health` reports the database only. Measured in `tests/e2e/production/fail-closed.spec.ts`. A post-deploy smoke test of the lead API is required.
- Admin rate limits (120 mutations and 10 exports per minute per staff user) are skipped when `RATE_LIMIT_HMAC_SECRET` is unset.

## Screenshots

No UI changed in Task 11, so no screenshots were added or regenerated. The existing synthetic screenshots are in `docs/screenshots` (360, 768 and 1440 px variants where applicable): admin (overview, denied, empty, leads, lead detail, leads error, notifications, outbox), advertise, catalog (admin locations, editor, location detail, locations empty and populated, readiness failure, settings), error-global, home, locations, login, not-found, partners and partner form states, and request-quote states (disabled, empty, error, success).
