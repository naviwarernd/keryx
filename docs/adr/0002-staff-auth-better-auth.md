# ADR 0002: Staff authentication with Better Auth

Status: accepted (Task 6, Release A)

## Versions
| Package | Version | Note |
|---|---|---|
| better-auth | 1.7.31 | pinned exactly, stable `latest` tag. Peers checked: next ^16, drizzle-orm ^0.45.2, drizzle-kit >=0.31.4, pg ^8 |

## Schema regeneration (required by ADR 0001)
ADR 0001 said the Better Auth tables were generated with `@better-auth/cli` 1.4.21 and must be rechecked. `@better-auth/cli` stopped at 1.4.x; the CLI that matches 1.7.x is the `auth` package. `auth@1.7.31 generate` was run in a scratch directory (outside the repo) against `better-auth@1.7.31` with the drizzle adapter, provider `pg`, Google social provider and no plugins.

Result: the generated `user`, `session`, `account`, `verification` tables, columns, nullability, defaults, unique constraints, indexes and relations are identical to `src/db/schema/identity.ts` and `drizzle/0000_release_a_schema.sql`. The only difference is the one already adopted deliberately: this repo uses `timestamptz` (`withTimezone: true`) where the generator emits plain `timestamp`. **No schema change and no new migration are needed.** Migrations from an empty database are covered by `tests/integration/staff-auth.test.ts` and `migrations.test.ts`.

## Decisions
- **Google only.** `emailAndPassword` is disabled and no plugins are enabled. Google's `email_verified` becomes `user.email_verified`.
- **Sign-up stays enabled.** The owner's first Google sign-in must create the `user` row that the bootstrap script needs. A user row grants nothing. Privileges come only from a `staff` row, and no code assigns privilege by email domain.
- **Database sessions, 7 days** (`expiresIn`), refreshed at most daily (`updateAge`). `cookieCache` is disabled so each request reads the session from the database. Cookies are HttpOnly, SameSite=Lax, Secure in production.
- **Trusted origins** are the exact origins of `BETTER_AUTH_URL` (falling back to `APP_URL`) and `APP_URL`. Nothing comes from the request Host header. `disableOriginCheck` and `disableCSRFCheck` are set to `false` explicitly because Better Auth otherwise skips origin checks when `NODE_ENV=test`.
- **Access check on every call** (`src/modules/identity/access.ts`): session, `user.email_verified`, staff row, `active`, role `ADMIN`, all re-read from the database. The decision is a pure function (`policy.ts`). `requireStaff()` throws `StaffAccessError` (401 or 403), `guardStaffRoute()` returns a generic JSON response, `getCurrentStaff()` returns the decision for pages. Layout gating is UX only; each handler and service must call these.
- **Bootstrap** is `pnpm admin:bootstrap --user-id <id>` or `--email <verified email>`. It needs an explicit identity, an existing user with a verified email, uses `DATABASE_MIGRATION_URL` (falls back to `DATABASE_URL`), is idempotent for the same user, refuses when a different ADMIN exists, serializes with an advisory lock, and writes a `STAFF_BOOTSTRAP_ADMIN` audit event. The script runs with the `react-server` condition so the `server-only` import in the audit module resolves. There is no browser endpoint.
- **Revocation** (`revocation.ts`) sets `active=false`, bumps `version`, deletes all sessions of the user and writes `STAFF_REVOKED`. Bootstrap will not reactivate a revoked admin.
- **Test helpers** (`testing.ts`) create users and signed session cookies only when `APP_ENV=test` and `NODE_ENV` is not `production`. No app code imports them.
- **Google MFA** is an operator policy on the Google account. The app does not enforce or claim it.
- **Google OAuth** could not be exercised in the sandbox (no network, no credentials). The callback flow is Better Auth's own and is untested here beyond origin and callback URL validation.
