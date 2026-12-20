# ADR 0003: Email delivery and the notification worker

Status: accepted (Task 9, Release A)

## Resend package or plain fetch
Decision: **plain `fetch`** to `POST https://api.resend.com/emails`. No new runtime dependency.

| Option | Assessment |
|---|---|
| `resend` package, stable `latest` 6.50.0 | Exact pin would be required. Its only peer is `@react-email/render` (optional use, we render our own text and HTML). It adds `postal-mime` and `standardwebhooks` as transitive dependencies for features we do not use (inbound mail, webhooks). |
| plain `fetch` | One endpoint, one header set. We control the timeout (`AbortSignal.timeout`), the `Idempotency-Key` header and the error mapping, and the unit tests mock `fetch` without a package mock. Node 22 and Next 16 both ship `fetch`. |

The API shape was taken from Resend's public documentation and was **not exercised against the real API**: the sandbox has no network and no key. All Resend behavior is covered with a mocked `fetch`. The first real send must be checked by the founder (see docs/06). If the contract changes, only `src/modules/notifications/email/resend.ts` changes.

## Error handling
The adapter never stores or logs provider response bodies or messages. Statuses map to fixed codes: 401/403 `PROVIDER_AUTH`, 429 `PROVIDER_RATE_LIMITED`, 409 `PROVIDER_CONFLICT` (retried, except a payload mismatch for the same key, `invalid_idempotent_request`, which is permanent; only that fixed error name is read from the body), 400/422 `PROVIDER_REJECTED` (permanent, not retried), 5xx and malformed success `PROVIDER_ERROR`, network `PROVIDER_NETWORK`, timeout `PROVIDER_TIMEOUT`. Anything unexpected becomes `UNKNOWN_ERROR`. Only these codes reach `outbox.last_error_code`.

## Worker
- **Claim**: one `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) ... RETURNING` statement sets `PROCESSING`, increments `attempt_count` and sets `lease_until` (2 minutes). No transaction is open during the network call.
- **Finish** is guarded by `state = 'PROCESSING'`, the claimed `attempt_count` and the claimed `lease_until`. A worker whose lease was taken over cannot overwrite the result (it logs `outbox.lease_lost`).
- **Retry**: exponential backoff 1, 2, 4, 8 minutes (capped at 1 hour), at most 5 attempts, then `FAILED` (dead letter). A row stuck in `PROCESSING` after 5 attempts is dead-lettered with `LEASE_EXPIRED` instead of being claimed again.
- **Idempotency**: the provider `Idempotency-Key` is the row's `event_key`, so a retry after an ambiguous failure (timeout after the provider accepted the mail) is deduplicated by the provider within its idempotency window. Delivery is therefore at least once at the worker and deduplicated by the provider. Without a provider window (log adapter) duplicates are possible only after a lease expiry during a send.
- **Recipients** are resolved at send time: the owner mailbox from `LEAD_NOTIFICATION_TO`, the requester from the lead. The outbox stores references only.
- **Templates** are plain text plus minimal escaped HTML. Subjects contain only the reference. The brief and contact details are never in an email. The acknowledgement states receipt only (no booking, confirmation or reservation, no response time).
- **Logs** use the redacted logger and carry the outbox id, kind, attempt and a safe code only.

## Fail closed
In production, `EMAIL_MODE=log` is rejected by the env contract and by `createEmailAdapter`/`LogEmailAdapter`. `EMAIL_MODE=resend` without `RESEND_API_KEY`, `EMAIL_FROM` or `LEAD_NOTIFICATION_TO` fails env parsing in production, whether or not public leads are enabled.

## Known limit
Manual retry (admin) resets `attempt_count` to 0 and keeps the event key, so a retried dead letter gets the full budget of 5 attempts. The provider deduplicates repeats of the same key within its window. The log adapter has no such window.
