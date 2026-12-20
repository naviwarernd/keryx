# ADR 0007: Portal invitations, token transport and flag relaxation (B2)

Status: accepted for the repository work. The advertiser portal stays off in production.

## Flag relaxation
`ENABLE_PILOT_PORTAL=true` is now accepted when `APP_ENV` is `development`, `test` or `preview`. `APP_ENV=production` with the flag true still fails env validation ("must be false in production until B12 and founder approval"), as ADR 0004 planned. The default stays false in every `.env*.example` file.

Validation can be skipped by code that reads the flag directly, so `isPilotPortalEnabled()` in `src/lib/env.ts` fails closed on its own: true only for the literal `"true"` and an `APP_ENV` of development, test or preview (unset counts as development). Every portal and organization route calls it first, before the session or any database read, and answers with a plain 404 when it is off. Staff organization routes (`/api/v1/admin/organizations/*`) sit behind the same flag because they only exist for the portal.

## Token transport
The invitation token is 32 random bytes (base64url, 43 characters), shown once to the inviting staff member for manual delivery. No email is sent (EMAIL stays a separate, later decision). The token travels as follows:

1. The staff member gives the recipient a link of the form `/portal/accept#token=<token>`.
2. A URL fragment is never sent to the server, never appears in access logs, and is not part of the `Referer` header. The accept page (FEAT-003) reads it client side, then removes it from the address bar and sends it in the JSON body of `POST /api/v1/portal/invitations/accept`.
3. The token is never accepted from a query string or a path segment. The `/portal/accept` response also sets `Referrer-Policy: no-referrer` as defense in depth, and portal responses are `Cache-Control: private, no-store`.

Only the SHA-256 hex digest is stored in `invitation.nonce_hash`. A high entropy random token does not need a slow or keyed hash. The digest is compared with `timingSafeEqual` after the database lookup. The token and digest are never written to audit rows or logs.

## Consumption
Acceptance needs a signed-in Better Auth user with a verified email that equals `intended_verified_email` (compared in lowercase). One `UPDATE invitation SET consumed_at, consumed_by WHERE nonce_hash AND consumed_at IS NULL AND expires_at > now() AND email matches AND organization ACTIVE RETURNING` guards concurrency: concurrent accepts serialize on the row lock and exactly one wins. Because the email condition is in the same statement, a wrong user cannot burn an invitation meant for someone else. Every failure (malformed, unknown, expired, used, revoked, wrong email, inactive organization) returns the same 404 `INVITATION_INVALID` response. Attempts are rate limited per user (10 per 15 minutes, HMAC keyed, through the existing `rate_limit_window` table; skipped only when `RATE_LIMIT_HMAC_SECRET` is unset, which is already required whenever leads are on).

An existing REVOKED membership is reactivated with the invited role when a new invitation is accepted. An existing ACTIVE membership only takes the invited role. Both bump `version`.

## Revoked invitations, no migration
`consumed_at` and `consumed_by` must be set together and `consumed_by` names a user, so a staff revocation cannot use them. A revoked invitation instead has `expires_at = created_at + 1 microsecond` (allowed by `invitation_expiry_check`). The normal lifetime is 72 hours, so a lifetime under one millisecond is an unambiguous revoked marker; `invitationStatus` in `src/modules/organizations/token.ts` derives PENDING, ACCEPTED, REVOKED and EXPIRED. The revocation itself is an audit event. If a later task needs a revocation timestamp or actor on the row, add a column then.

## Policies stay separate
Staff access (`policy.ts`, `requireStaff`) is unchanged. Member access (`membership-policy.ts`, `membership-access.ts`) re-reads the session, `user.email_verified`, an ACTIVE membership of the caller and an ACTIVE organization on every call. A client supplied organization id only selects among the caller's own memberships (the query filters by user id in SQL). A foreign, unknown, malformed, revoked or inactive organization all give the same 404. A staff user is not a member unless invited, and a member is never staff. VIEWER cannot upload or renew; ADMIN can (pure `can()` helper, no endpoint yet).

## Not done in B2
Linking an existing lead to an organization: the `lead` table has no organization column and B2 adds no migration, so there is no link operation. Suspending or archiving an organization has no endpoint (membership revocation does). Both are candidates for a later task.
