# Preview deployment runbook (founder steps)

Status: written in Task 11 (v0.11.0). **Nothing in this runbook has been run.** No Vercel project, Neon database, Google client, Resend account or Turnstile site was created from the repository. Every step below is for the founder to carry out in the provider dashboards. Values shown are fake placeholders. Enter real values only in provider dashboards, never in chat, the repository, logs or screenshots.

Related: `docs/05-deployment-and-qa.md` (environment table, deploy sequence, least-privilege grants, rehearsal), `docs/06-founder-launch-checklist.md` (decisions and sign-off), `docs/release-a-verification.md` (what was and was not verified).

## Goal

A private, protected, noindex preview that uses its own database, its own keys and synthetic data only. It never sends live email and never takes real leads.

## 1. Vercel project

1. Create a private Vercel project connected to the private GitHub repository. Use a plan that permits a commercial site (see the Hobby note in `docs/05-deployment-and-qa.md`). Confirm spend settings first.
2. Build command `pnpm build`, install command `pnpm install --frozen-lockfile`, Node 22.x.
3. Turn on Deployment Protection for Preview deployments (Vercel Authentication or password protection) so only the team can open them. Do not use a public preview link.
4. Keep Production environment variables empty until the production decision. Set variables per scope: Preview only for this runbook.

## 2. Neon database (separate from production)

1. Create a **separate Neon project** for preview (preferred), or at minimum a separate branch with independent roles. The database name must contain `preview` (for example `keryx_preview`). Never copy production data into it.
2. Create two roles in that database:
   - **Migrator role** (owns the tables): used only by `DATABASE_MIGRATION_URL`, direct (non-pooled) connection.
   - **App role** `keryx_app` (least privilege): used by `DATABASE_URL`, pooled connection. Run this as the migrator or owner, then set the role password in the Neon dashboard:

```sql
CREATE ROLE keryx_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO keryx_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO keryx_app;
-- Re-run the GRANT above after any migration that adds tables, or set default privileges:
-- ALTER DEFAULT PRIVILEGES FOR ROLE <migration_owner> IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO keryx_app;
```

   The app role has no `TRIGGER`, `TRUNCATE`, ownership or DDL rights. `tests/integration/least-privilege-role.test.ts` proves this on a local PostgreSQL. It has **not** been proven on Neon. After creating the role, confirm on Neon that, as `keryx_app`, `UPDATE audit_event ...` and `TRUNCATE audit_event` fail and a normal page and lead flow works.
3. Run the grants after step 5 (migration), because the tables must exist first.

## 3. Preview environment variables

Set these in Vercel, scope Preview. Names come from `.env.preview.example` (names only). Values below are fake examples of the shape; never reuse them.

| Variable | Preview value (fake shape) | Note |
| --- | --- | --- |
| `NODE_ENV` | `production` | Vercel sets it. Preview is told apart by `APP_ENV`, not `NODE_ENV`. |
| `APP_ENV` | `preview` | Required. Keeps the site noindex and robots disallow-all. |
| `APP_URL`, `NEXT_PUBLIC_SITE_URL`, `BETTER_AUTH_URL` | `https://keryx-preview.example.test` | The exact protected preview origin or a stable alias. |
| `DATABASE_URL` | `postgres://keryx_app@<pooled host>/keryx_preview` plus the password set in Neon | App role, pooled. |
| `DATABASE_MIGRATION_URL` | `postgres://keryx_migrator@<direct host>/keryx_preview` plus the password set in Neon | Migrator role, direct. |
| `BETTER_AUTH_SECRET` | 32+ random characters | Different from every other secret. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `FAKE-client-id`, `FAKE-secret` | A separate preview OAuth client, see section 4. |
| `EMAIL_MODE` | `log` | `resend` is rejected when `APP_ENV=preview`. |
| `RESEND_API_KEY`, `EMAIL_FROM`, `LEAD_NOTIFICATION_TO` | leave unset | Not used in log mode. |
| `ENABLE_PUBLIC_INVENTORY` | `false` | Keep false. |
| `ENABLE_PUBLIC_LEADS` | `false` | Turn on only for a deliberate synthetic test, see below. |
| `ENABLE_PILOT_PORTAL` | `false` | Keep false unless deliberately testing the portal with synthetic data (allowed in preview, never in production). |
| `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare **test** keys | Only needed when leads are on. Never production keys. |
| `RATE_LIMIT_HMAC_SECRET` | 32+ random characters | Needed for leads and for admin rate limits (unset skips admin limits; **go-live checklist: set it in production even while leads are off**). |
| `CRON_SECRET` | unset | Leave unset so `/api/cron/outbox` answers 404. |
| `NEXT_PUBLIC_WHATSAPP_NUMBER`, `NEXT_PUBLIC_CONTACT_EMAIL` | unset | Only confirmed real values may ever be shown. |
| `BLOB_*` | unset | Release B only. |

`ENABLE_PUBLIC_LEADS=true` is allowed in preview only with Turnstile test keys (or dedicated preview keys), a database holding synthetic data only, and a protected deployment. Submit only fake names and `example.test` addresses. Do not invite real prospects. Turn the flag back to `false` afterwards.

## 4. Google sign-in (separate OAuth client)

1. In Google Cloud Console create a **separate** OAuth client (Web application) for preview. Do not reuse the production or local client.
2. Authorized redirect URI: exactly `https://<preview origin>/api/auth/callback/google`. No wildcards. Authorized JavaScript origin: the preview origin.
3. Put the client id and secret only in Vercel Preview variables.
4. Turn on 2-Step Verification for the staff Google account. The app does not check it.
5. The live Google flow has never been run from the repository environment. Treat the first sign-in as the real test.

## 5. Migrate and seed

Run from a trusted machine with the preview URLs in the shell (not committed, not echoed). Do not paste connection strings into chat or tickets.

```bash
# migrator role, direct connection
DATABASE_MIGRATION_URL=<preview migrator url> pnpm db:migrate

# synthetic data only. All three guards must pass or the script refuses.
APP_ENV=preview SEED_CONFIRM_SYNTHETIC=yes DATABASE_URL=<preview app url> \
  pnpm db:seed:preview --database-label=keryx_preview
```

The label must equal the database name or host in `DATABASE_URL`. The database name must contain `preview`, `test` or `dev`, and neither the name, host nor label may contain `prod`. A refusal prints a reason and never prints a connection string. Then apply the `keryx_app` grants from section 2 (again after any later migration that adds tables). Seed data is drafts only: no published placements and no prices.

## 6. Bootstrap the first admin

1. Open `https://<preview origin>/login` (you must pass Deployment Protection first) and sign in with the staff Google account once. The denial state at `/admin` is expected.
2. Grant ADMIN from a trusted machine:

```bash
DATABASE_MIGRATION_URL=<preview migrator url> pnpm admin:bootstrap --email <verified staff email>
```

   The script is idempotent for the same user and refuses when a different ADMIN already exists.
3. Reload `/admin`. You should see the overview.

## 7. Smoke tests

`GET /api/health` only reports the database. It returns `{"status":"ok","version":"...","appEnv":"preview","db":true}` with `Cache-Control: no-store` and 200, or `{"status":"degraded", ...,"db":false}` with 503. It does **not** report environment errors. The app parses its environment lazily, per request. Measured in the production e2e project (`tests/e2e/production/fail-closed.spec.ts`): with `APP_ENV=production` and `EMAIL_MODE=log` the server still boots and serves static pages, `robots.txt`, the sitemap and `/login` with 200, while `/api/health` and the lead API return 503. So a green deploy is not proof of a good environment. Run the lead API check below as well:

- [ ] `GET /api/health` returns 200 with `status: "ok"`, `db: true`, `appEnv: "preview"`, and contains no secrets.
- [ ] `GET /robots.txt` says `Disallow: /` and lists no sitemap.
- [ ] Response headers on `/` include `X-Robots-Tag: noindex, nofollow`, and the page HTML has a noindex robots meta.
- [ ] `/`, `/advertise`, `/partners`, `/locations`, `/request-quote` load. With leads off, the form pages show the "not open yet" copy. `/locations` shows the empty state.
- [ ] `POST /api/v1/leads` with the flag off returns 503 (not a stack trace).
- [ ] `/login` loads, Google sign-in completes for the staff account, `/admin` loads after bootstrap and shows a denial for any other account.
- [ ] With the flag on (synthetic only, Turnstile test keys): submit one fake advertiser lead, see it in `/admin/leads`, change its state, add a note, check `/admin/outbox` shows the log-mode rows and no real email was sent.
- [ ] Download the CSV export once from `/admin/leads`. Admin limits are 120 changes and 10 exports per minute per staff user and apply only when `RATE_LIMIT_HMAC_SECRET` is set; they are covered by integration tests, so this is optional to repeat by hand.
- [ ] Vercel logs show no connection strings, emails or message text.

## 8. Noindex verification

- [ ] `curl -sI https://<preview origin>/` (with the protection bypass you use) shows `x-robots-tag: noindex, nofollow`.
- [ ] `robots.txt` is disallow-all, no `Sitemap:` line.
- [ ] Deployment Protection is on, so the URL is not publicly reachable.
- [ ] The page `<head>` has `<meta name="robots" content="noindex, nofollow">`.

## 9. Preview acceptance checklist

- [ ] All checks in section 7 and 8 pass.
- [ ] CI is green on the pull request (the workflow in `.github/workflows/ci.yml` has never run; the first run may need fixes, for example a pinned action version or the `postgres` image tag).
- [ ] Keyboard-only pass over `/request-quote` and `/partners#enquire` and the admin lead page; mobile (360 px) and desktop (1440 px) visual check.
- [ ] Preview database contains synthetic rows only. No production data, no real personal data.
- [ ] Least-privilege app role verified on Neon (section 2).
- [ ] Backup and restore rehearsal done (section 11).
- [ ] The founder records the result in `docs/06-founder-launch-checklist.md` decision log.

## 10. What to screenshot

Take screenshots only of synthetic data, with no URLs containing secrets and no real email addresses: home, request-quote (flag off and flag on), the admin leads list and one lead detail, `/admin/outbox`, and the `/api/health` JSON. Store them outside the repository or under `docs/screenshots` with a synthetic label. Do not capture the Vercel or Neon dashboards if they show connection strings or tokens.

## 11. Backup and restore rehearsal (founder, not yet done)

`pg_dump` and `pg_restore` were not available where the repository tests ran, so backup and restore is **NOT VERIFIED**. Before any real data:

1. In Neon, note the plan's restore window.
2. Create a branch or point-in-time restore of the preview database into an isolated target (not over the original).
3. Connect to the restored target and compare row counts for `lead`, `lead_note`, `audit_event` and `outbox`, and confirm the append-only triggers exist.
4. Record date, restore time taken and data loss window in the decision log. Compare with the proposed RPO 24 h and RTO 4 h in `docs/05-deployment-and-qa.md`.

Optionally, run `pnpm db:rehearse` against a throwaway PostgreSQL (set `TEST_DATABASE_URL`) on a machine that has `pg_dump` and `pg_restore` to exercise the dump and restore path in `scripts/rehearse-migrations.ts`.

## 12. Rollback

- Prefer **rolling forward**. Migrations in Release A are additive; do not write destructive down-migrations.
- To stop intake quickly: set `ENABLE_PUBLIC_LEADS=false` (and `ENABLE_PUBLIC_INVENTORY=false`) in Vercel and redeploy. The forms then show the "not open yet" copy and the API answers 503.
- Revert the app by promoting the previous Vercel deployment. This is safe only while the schema is backward compatible with it.
- Restore the database **only by explicit owner decision**, after the data loss window is known. Restore into a new target first, then switch `DATABASE_URL`. Never restore blindly over live data.
- Record the release and the rollback in the decision log.

## 13. Release B staging (pilot portal, preview only)

Status: **nothing in this section has been run.** No Neon project, Vercel deployment or real sign-in exists. Release B (0.12.0 to 0.21.0) is built and gated, and verified only on synthetic data in disposable databases (`docs/release-b-verification.md`). Staging is the founder's step, and the founder signs off (13.7). Do not enable anything in production.

### 13.1 Separate preview database

Use the separate Neon preview project from section 2, with its own roles and a database name that contains `preview`. Never point a preview at the production database and never copy production data into it. Release B tables hold personal data (organizations, invitations, payments, files, delivery logs, statements), so the preview holds synthetic rows only until the founder decides otherwise in writing.

### 13.2 `btree_gist` and migrations 0002 to latest

Migration `0003` creates the `btree_gist` extension and the exclusion constraint (migrations `0002` to `0012` are all Release B) that stops two active reservations overlapping on one inventory unit. This was proven on embedded PostgreSQL 17 and 18 only. On Neon:

1. Run `pnpm db:migrate` as the migrator role (direct connection). If `CREATE EXTENSION btree_gist` is refused for that role, stop and ask Neon support or use an owner role for that one statement. Do not skip it: without the constraint, double booking is possible.
2. Confirm: `SELECT extname FROM pg_extension WHERE extname = 'btree_gist';` returns one row, and `SELECT conname FROM pg_constraint WHERE contype = 'x' AND conrelid = 'reservation'::regclass;` returns the exclusion constraint.
3. Confirm all migrations are applied (the latest is `0012`) and re-run the `keryx_app` grants from section 2 for the new tables.
4. As `keryx_app`, confirm that `UPDATE audit_event`, `TRUNCATE audit_event` and an UPDATE of a `PAID` settlement fail.
5. Record the result in the decision log. Until this is done, `btree_gist` on Neon is NOT VERIFIED.

### 13.3 Variables for the pilot portal (Preview scope only)

| Variable | Preview value | Note |
| --- | --- | --- |
| `ENABLE_PILOT_PORTAL` | `true` only while running the staging checks | **Only in Preview.** Environment validation rejects `true` when `APP_ENV=production`. Keep it unset or `false` in Production. Set it back to `false` when the checks end. |
| `RATE_LIMIT_HMAC_SECRET` | 32+ random characters, different from `BETTER_AUTH_SECRET` | **Required** in preview when the portal flag is on (validation fails otherwise). Before B11 a missing secret silently turned off every portal and admin write rate limit. |
| `PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF` | `true` once a second ADMIN exists | The staff user who reported a payment cannot verify it. Default false. With one ADMIN, keep false or the step is impossible. ADR 0014. |
| `CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF` | `true` once a second ADMIN exists | The staff user who overrode a scan cannot approve that creative. Default false. ADR 0014. |
| `CREATIVE_STORAGE_MODE` | `off` | See 13.4. |
| `CRON_SECRET` | unset | The hold-expiry cron route answers 404 without it. It is not scheduled anywhere (13.6). |
| `BLOB_STORE_ID`, `BLOB_READ_WRITE_TOKEN`, `BLOB_WEBHOOK_PUBLIC_KEY` | unset | Not used: no real Blob adapter exists. |

### 13.4 Creative storage in preview

- `CREATIVE_STORAGE_MODE=test` is **not allowed** in preview: environment validation rejects it when `APP_ENV=preview`. The in-memory test adapter loses files on restart, stores nothing durable and must never hold real customer files. Do not work around it.
- `vercel-blob` is **not built**: the mode answers 503. No real Blob adapter and no real malware scanner exist.
- So in preview keep `CREATIVE_STORAGE_MODE=off`. Uploads answer a typed 503 and the portal says "Uploads are not enabled yet." The creative gate needs an approved, verified creative, so a booking cannot be scheduled in preview through the normal path. The full journey (including upload, scan and approval) was exercised only in a disposable test environment with the test adapter (`tests/e2e/pilot`).
- Before any real customer file: build and review the real Blob adapter (private, write-once keys, scoped tokens) and a real scanner, then re-run the file-security suite against them.

### 13.5 Preview smoke checks for Release B

With the flag on in preview, synthetic data, deployment protection on:

- [ ] `/portal` and `/admin/quotes` load for the right principals, answer `private, no-store` with noindex, and are absent from `/sitemap.xml` and allowed by no `robots.txt` rule.
- [ ] With the flag set back to `false` and a redeploy, `/portal`, `/admin/quotes`, `/admin/bookings` and `GET /api/v1/portal/bookings` answer 404.
- [ ] A member of organization B gets the same 404 for a booking of organization A as for an unknown id.
- [ ] Vercel logs hold no connection string, email address, invitation token, payment reference or file content.
- [ ] Real Google sign-in works for the staff account and for one invited test member (NOT VERIFIED until done).

### 13.6 Known operational gaps in the repository

- No `vercel.json` exists, so **no cron is scheduled**. Holds expire on read and write and from the admin "Expire due holds" action. To schedule `GET /api/cron/expire-holds` you would add a cron configuration and set `CRON_SECRET`. That has not been done or tested on Vercel.
- **No cleanup job** exists for `rate_limit_window` and idempotency rows (`docs/release-b-retention.md`). They grow until a job or a manual delete exists.
- Retention periods are proposals awaiting founder and legal approval. Only the creative purge and hold expiry are automated, and neither is scheduled.

### 13.7 Founder sign-off checklist (B11)

Each B11 requirement, with the evidence in the repository and what only the founder can confirm. "Automated" means it passed in disposable databases on synthetic data on 2027-01-01 (`docs/release-b-verification.md`).

| B11 requirement | Evidence | Founder confirms |
| --- | --- | --- |
| Full pilot journey, enquiry to report | `tests/e2e/pilot/journey.spec.ts`, screenshots `docs/screenshots/journey-*` | [ ] Reviewed the screenshots. Understands that this is synthetic and not a live screen. |
| Tenant isolation | `tests/integration/tenant-isolation-sweep.test.ts`, `tests/e2e/pilot/tenant-isolation.spec.ts`, DTO allowlist drift test | [ ] Accepts `docs/release-b-security-qa.md` sections 6 and 13 |
| Authorization and legal/safety gating | `authz-matrix.test.ts`, `authz-actions-matrix.test.ts`, route coverage test, commitment and scheduling gate tests | [ ] Legal and safety approvals exist for the real site (not software) |
| Print and media file security | `file-security-regression.test.ts`, B6 tests | [ ] Accepts that no real store or scanner exists yet |
| Concurrent holds | `concurrency-scale.test.ts`, B4 concurrency tests on PostgreSQL 17 and 18 | [ ] Confirms the Neon `btree_gist` check (13.2) |
| Invalid transitions | state machine unit and integration tests, negative-path e2e | [ ] |
| Partial payment | B5 billing tests, journey steps 9 and 10 | [ ] Confirms money is verified from real bank or MoMo records, not screenshots |
| Report with missing logs | B9 tests, journey report steps | [ ] Accepts "Delivery count unavailable" when logs are missing |
| Retention | `retention-purge.test.ts`, `docs/release-b-retention.md` | [ ] Approves or changes the retention proposals with legal advice |
| Backup and restore | `pnpm db:rehearse` (upgrade path OK, dump and restore NOT VERIFIED) | [ ] Performs the restore rehearsal from section 11 |
| Security findings | `docs/release-b-security-qa.md` sections 1 and 9 | [ ] Accepts or schedules each open row |
| Maker-checker | ADR 0014 | [ ] Decides when a second ADMIN exists and turns both flags on |

### 13.8 Still required before production

Release B must not be enabled in production until all of these are done. Software alone cannot do most of them.

- **B8**: real CMS and hardware validation, offline recovery tests, a real log source (`docs/pilot/`). Not done.
- **B12**: field acceptance with an approved placement and an authorized advertiser, real logs and photos, a verified receipt and a published report. Not done.
- Legal, tax and insurance approvals (contract terms, tax treatment of invoices and host shares, site and operator insurance, privacy notice and data processing for advertisers).
- A real private Blob adapter and a real malware scanner, with the file-security suite re-run against them.
- Real Google sign-in verified for staff and for invited members.
- `btree_gist` and least-privilege role verified on Neon, and a backup and restore rehearsal.
- Cron scheduling configured (if wanted), plus a cleanup job for `rate_limit_window` and idempotency rows.
- Both maker-checker flags on, with at least two ADMIN users.
- A reviewed code change that lifts the production rejection of `ENABLE_PILOT_PORTAL`, made only after the above and the founder's written approval. B8 and B12 stay unticked in `.kiro/specs/keryx-pilot-operations/tasks.md` until they are real.
