# Release B security QA

Status: started in B11 FEAT-002 (known-gap triage). Later B11 work extends this file with the authorization matrix, the tenant-isolation sweep, the file-security regression suite and the log and audit PII scan. Sections that are not written yet are listed under "Still to come" and nothing here claims they were verified.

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

## 3. Still to come in B11

These sections are not written yet and nothing above verifies them: the authorization matrix over every Release B route and action, the tenant-isolation sweep, the file-security regression suite, CSV and HTML escaping across downloads, the log and audit PII scan, rate limit and CSRF coverage, the client-bundle leak test extended to Release B chunks, the dependency audit and secret scan results, and the concurrency and stability results. Real results go in `docs/release-b-verification.md`.
