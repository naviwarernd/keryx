# ADR 0014: Strict maker-checker mode, single-use upload completion and the authorization matrix test (B11)

Status: accepted for B11 (0.21.0). Behind `ENABLE_PILOT_PORTAL`. Verified with synthetic fixtures only.

## Context
B11 triaged every known gap from the CHANGELOG and ADRs 0004 to 0013 (`docs/release-b-security-qa.md`, section 1) and fixed only the small ones. Three decisions need a record.

## 1. Strict maker-checker mode
Two optional environment flags, each read only for the literal string `true`, default false:

- `PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF`: the staff user who reported a payment cannot verify it. The service answers 403 `FORBIDDEN` and writes nothing. Rejecting a payment is not restricted.
- `CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF`: the staff user who overrode the scan of a file cannot approve that creative. Rejecting is not restricted. A file with a clean scan has no override, so no restriction applies.

Why default false: a deployment with one ADMIN would be unable to complete either step. Development, test and a single-founder preview need the default. The production example env file sets both to `true`. **Recommendation: enable both in production once a second ADMIN exists, and not before.** Turning either on with a single ADMIN blocks that step for that admin by design.

The guard lives in the service layer (`src/modules/billing`, `src/modules/creatives`), not in the route, so the server actions and the API share it. Services accept a test override so the behaviour is tested without environment mutation. The flags are not a substitute for separation of duties in the business: they compare user ids only.

Also added in the same change: settlement approval requires an explicit `acknowledgeReportedPayments: true` when the statement has REPORTED (unverified) payments, and the audit metadata records the count acknowledged. This is an acknowledgement, not a block (ADR 0013 keeps REPORTED payments as a warning).

## 2. Upload completion is single-use
`completeUpload` now rejects a second completion on an asset that already has a version (`INVALID_TRANSITION`, 422). Before, a reused token could complete again and the replay path could overwrite the stored object. The test adapter also refuses a second write to the same key (`ALREADY_UPLOADED`, 409 on the test-upload routes). A replacement file is a new asset version through a new token. The old idempotent-replay test for completion was replaced by a test of the new rule. A real store adapter must make writes to a key write-once as well; that adapter does not exist yet.

## 3. Authorization matrix enforcement test
The Release B surface is enumerated from the filesystem by `tests/helpers/route-enumerator.ts`: every route handler, page and server action under `api/v1/admin`, `api/v1/portal`, `api/cron`, `(portal)` and `admin`, minus an explicit Release A allowlist. A route in those roots is Release B by default.

`tests/helpers/release-b-registry.ts` holds one entry per route method, page and action. `tests/unit/release-b-route-coverage.test.ts` fails when the enumeration and the registry differ in either direction. The registry drives the matrices: `tests/integration/authz-matrix.test.ts` (each handler against anonymous, signed-in non-member, staff, member ADVERTISER_ADMIN, member VIEWER, member of another organization, revoked member and inactive staff, with the flag on and off, plus origin checks on every mutating route and zero side effects by snapshotting all tables), `authz-actions-matrix.test.ts` (server actions), `tests/unit/release-b-page-guards.test.ts` (flag guard before the first await on every page) and `tests/e2e/flag-off-matrix.spec.ts` (every route and page against a flag-off build).

The consequence is that a developer who adds a Release B route must add a registry entry, and that entry is then exercised for every principal. The test does not decide the expected status for a new route: the author does, in the registry. Server action CSRF cannot be tested in process (Next.js compares `Origin` and `Host` internally) and is not verified.

## 4. `RATE_LIMIT_HMAC_SECRET` is required in preview when the portal is on
The B11 suites found that with `ENABLE_PILOT_PORTAL=true` and no `RATE_LIMIT_HMAC_SECRET`, the admin and portal write rate limits silently skipped counting. Environment validation now fails when `ENABLE_PILOT_PORTAL=true` and `APP_ENV=preview` and the secret is missing, and it must differ from `BETTER_AUTH_SECRET` whenever the flag is on. Development and test still skip limiting by design. Production already requires the secret and rejects the flag. The preview runbook lists the variable.

## Not decided here
No payout cap database constraint (needs a cross-revision net calculation; service-only, see ADR 0013). No real Blob adapter, no scanner, no cleanup job for `rate_limit_window` and idempotency keys, no scheduled cron. These are listed in `docs/release-b-security-qa.md` and `docs/release-b-retention.md`.
