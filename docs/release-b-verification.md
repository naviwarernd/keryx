# Release B verification log (v0.21.0, task B11 repository side)

Date: 2027-01-01 (sandbox clock). Branch `release-b-b11-pilot-qa`, based on the merged v0.20.0 code. Every result below comes from a command run in this session on the tree that was committed. Nothing was deployed, and no real account, provider or credential was used. All data is synthetic and lives in disposable databases.

**Status: Release B exists, is gated behind `ENABLE_PILOT_PORTAL`, and has been verified only with synthetic fixtures and test adapters. It has not been verified against Neon, real Google sign-in, a real object store, a real scanner or real hardware.** Staging and founder sign-off are pending. B8 and B12 are not done and cannot be done by software.

## Environment

| Item | Value |
| --- | --- |
| Node | v24.24.0 (project targets 22.x, so pnpm prints an engines warning) |
| pnpm | 12.28.0 |
| Playwright | Chromium headless shell 1232 via `PLAYWRIGHT_CHROMIUM_EXECUTABLE` |
| PostgreSQL 18 | embedded-postgres 18.7.0-beta.19 (repository devDependency, test only) |
| PostgreSQL 17 | embedded-postgres 17.12.0-beta.19, installed outside the repository (`/projects/sandbox/.pg17`), run as non-root through `unshare`. No package.json or lockfile change. |
| Dependencies | No change in 0.21.0. `pnpm install --frozen-lockfile` succeeded, `pnpm-lock.yaml` is unchanged, only the `package.json` version changed. |

## Commands and results

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | pass |
| `pnpm lint` | pass (exit 0) |
| `pnpm typecheck` | pass (exit 0) |
| `pnpm test` | 43 files, 624 tests passed |
| `pnpm test:integration` (PostgreSQL 18) | 57 files, 845 tests passed, no `57P01` line in the output |
| PostgreSQL 17 harness (`/projects/sandbox/.pg17/run.mjs`, 4 workers) | 845 tests passed, 0 failed, 0 skipped (273 suites) |
| `pnpm build` | succeeds |
| `PLAYWRIGHT_CHROMIUM_EXECUTABLE=<headless shell> pnpm test:e2e` (full suite) | 237 passed, 50 skipped, 0 failed, 4.6 minutes |
| `pnpm security:audit` | No known vulnerabilities found (production dependencies, moderate and above) |
| `pnpm security:secrets` | OK (final run, after the docs were written, in the Final scan table below) |
| `pnpm db:generate` | "No schema changes, nothing to migrate" (no drift, no new migration in B11) |
| `pnpm db:rehearse` (embedded PostgreSQL 18 via a temporary wrapper, not committed) | 4 OK, 2 NOT VERIFIED lines for one step (backup and restore): empty database migration (44 tables, 43 triggers), upgrade 0000 to latest with synthetic rows, upgrade from the v0.11.0 schema (0000 and 0001) to Release B with synthetic rows (27 new tables empty, exclusion constraint and triggers present), seed synthetic Release B rows after the upgrade and verify constraints. Backup and restore: NOT VERIFIED |
| `pnpm test:stability -- --runs 5 --scale 2 --files concurrency-scale.test.ts billing-routes.test.ts` | 5 of 5 runs clean (21 tests per run), 0 flaky tests |

The 50 skipped e2e tests are the screenshot specs, gated by `SCREENSHOTS=1`. They are skipped in a normal run and are not failures.

### Earlier measurements in this task (not repeated on the final commit)

- Concurrency suite at larger scale (`KERYX_CONCURRENCY_SCALE` 1, 10 runs, and 3, 5 runs): 15 of 15 runs clean, 0 flaky tests.
- Each integration file added in B11 was also run on PostgreSQL 17 when it was added.

### The `57P01` investigation

One unexplained `57P01` (terminating connection due to administrator command) was seen once at the `billing-routes.test.ts` teardown on PostgreSQL 18. Results:

- 12 isolated runs of `billing-routes.test.ts` on PG18 before any change: 0 occurrences.
- Hardening applied: the scratch-database pool in `tests/integration/helpers/database.ts` now has an `error` listener, as the application pool and the Release A fix already did. The likely mechanism is `DROP DATABASE ... WITH (FORCE)` ending a session on an idle pooled client while no listener exists.
- After the change: 10 more isolated runs on the final code, 10 of 10 passed, 0 `57P01`. Full PG18 and PG17 suites ran clean, 0 `57P01`.
- **Conclusion:** the event never reproduced (0 of about 25 isolated runs and 0 in every full run), so the cause is **unconfirmed**. The listener is a plausible fix but is not proven to be the fix. If it reappears, record the test file and the run number.

## What was NOT verified

- **Neon.** No Neon project exists. `btree_gist`, the exclusion constraint, the append-only triggers and the least-privilege `keryx_app` role were proven only on embedded PostgreSQL 17 and 18. `docs/preview-runbook.md` section 13.2 has the manual check.
- **Real Google sign-in** for staff or advertisers. Tests use `APP_ENV=test` sessions created directly in a disposable database. Every "signed in" step in every test, including the browser journey, used that helper.
- **`pg_dump` and `pg_restore`.** Not on PATH and not shipped with embedded-postgres. The dump and restore step of `pnpm db:rehearse` reports NOT VERIFIED and has never executed. Point-in-time restore on the provider is also unverified.
- **Server action CSRF in process.** Next.js compares `Origin` and `Host` inside its own runtime, so it cannot be tested by calling an action directly. Route handlers are covered (every mutating Release B route, see `docs/release-b-security-qa.md` section 5). The server action behaviour relies on the framework and was not verified.
- **Better Auth login CSRF** (finding F3): `POST /api/auth/sign-in/social` with a foreign Origin and no cookie is accepted. Documented, not changed.
- **A real object store and a real malware scanner.** Only the in-memory test adapter and a test scanner were used. The `vercel-blob` mode and a real scanner are not built.
- **Real hardware, a real CMS and real screen logs** (B8, B12). The journey proves the software flow on synthetic rows only. Nothing here is evidence that any screen showed any creative.
- **Legal, tax and insurance approvals.** Retention periods in `docs/release-b-retention.md` are proposals awaiting founder and legal approval.
- **Node 22 and CI.** All runs used Node 24.24.0. `.github/workflows/ci.yml` has not been run.
- **Scheduled jobs.** The repository has no `vercel.json`, so no cron is scheduled. The cron routes were tested by direct calls with a bearer secret only. There is no cleanup job for `rate_limit_window` or idempotency keys (see `docs/release-b-retention.md`).
- **Timing side channels, Lighthouse scores, load and performance tests.** Not run.
- **Time passing.** The journey moves dates in the disposable database (booking and report period, payment verified date, hold expiry) to simulate time. The dates are not real elapsed time.
- **Stability.** Repeated-run evidence is a modest sample (5 runs of two files on the final commit, 15 runs of the concurrency file earlier). The full integration suite was run once per PostgreSQL version, not looped.

## What the journey covers (synthetic)

`tests/e2e/pilot/journey.spec.ts` (11 serial tests on a dedicated app on port 3105, flag on, `APP_ENV=test`, test storage adapter, own embedded PostgreSQL): public enquiry, qualification, organization and invitation, member acceptance, capacity units, quote with test prices typed by the test, hold, send, acceptance, confirm, partial payment, blockers, remaining payment, PNG upload, test scan, approval, schedule, LIVE, import dry run and apply, report draft and publish, member report and download, COMPLETED, renewal request, renewal quote start, host agreement, statement draft, approval and manual payout, downloads. `negative-paths.spec.ts` (6) and `tenant-isolation.spec.ts` (4) cover competing quotes, expired hold, expired approval, open incident, payment reversal after scheduling, rejected creative, cross-organization 404 parity, viewer denial, cache headers, noindex and sitemap. The flag-off and authorization matrices are in `tests/e2e/flag-off-matrix.spec.ts`, `tests/integration/authz-matrix.test.ts` and `authz-actions-matrix.test.ts`. Details: `docs/release-b-security-qa.md`.

## Screenshots index

Synthetic test fixtures in a disposable database, 1440 px wide, captured with `SCREENSHOTS=1` on the `chromium-pilot` project. Files are in `docs/screenshots/`.

| File | Step |
| --- | --- |
| `journey-01-public-enquiry-received-1440.png` | Public enquiry received |
| `journey-02-lead-qualified-1440.png` | Lead qualified by staff |
| `journey-03-invitation-created-1440.png` | Organization and invitation created |
| `journey-04-member-portal-empty-1440.png` | Member portal after accepting |
| `journey-05-capacity-units-1440.png` | Capacity units set |
| `journey-06-quote-draft-1440.png` | Quote draft with test prices |
| `journey-07-quote-held-1440.png` | Quote held |
| `journey-08-booking-confirmed-1440.png` | Booking and invoice confirmed |
| `journey-09-booking-partial-payment-1440.png` | Partial payment verified |
| `journey-10-member-blockers-1440.png` | Blockers visible to the member |
| `journey-11-member-creative-in-review-1440.png` | Member creative in review |
| `journey-12-creative-approved-1440.png` | Creative approved |
| `journey-13-booking-scheduled-1440.png` | Booking scheduled |
| `journey-14-booking-live-1440.png` | Activation confirmed LIVE |
| `journey-15-log-import-dry-run-1440.png` | Synthetic log import dry run |
| `journey-16-log-import-applied-1440.png` | Import applied |
| `journey-17-report-draft-1440.png` | Report draft |
| `journey-18-member-report-1440.png` | Member sees the published report |
| `journey-19-booking-completed-1440.png` | Booking completed |
| `journey-20-member-renewal-requested-1440.png` | Member renewal request |
| `journey-21-renewal-quote-started-1440.png` | Renewal quote started |
| `journey-22-statement-draft-1440.png` | Host statement draft |
| `journey-23-statement-paid-manually-1440.png` | Statement marked paid manually |

Earlier Release B screenshots (`admin-quote*`, `admin-booking*`, `admin-creatives-*`, `delivery-*`, `portal-*`, `settlements-*`, `inventory-*`) are unchanged.

## Final scan

| Command | Result |
| --- | --- |
| `pnpm security:secrets` | OK, 613 files, 12 patterns, no matches (run after all docs were written) |
