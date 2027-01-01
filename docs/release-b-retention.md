# Release A and B data retention

Status: **proposal awaiting founder and legal approval.** Nothing in this file is an approved policy. The "proposed retention" column comes from `docs/04-security-and-operations.md` (privacy section) and from configured defaults in code. Statutory periods for contracts, invoices and tax records are **not** guessed here; the founder and a qualified adviser decide them.

## What is automated today

Two cleanup paths exist in code. Both are bounded and idempotent, and both are covered by `tests/integration/retention-purge.test.ts` (plus `tests/integration/creatives.test.ts`, `quotes.test.ts` and `reservations.test.ts`).

| Path | Code | Bound per run | Idempotent | Scheduled? |
| --- | --- | --- | --- | --- |
| Creative upload purge: deletes UPLOADING or REJECTED creative assets past `retention_until` that no creative version references, the object first and then the row, with a `CREATIVE_ASSET_PURGED` audit row (counts and status only) | `purgeExpiredAssets` (admin action and `/api/v1/admin/creatives/purge`), `purgeExpiredAssetsSystem` (`/api/cron/purge-creatives`) in `src/modules/creatives/service.ts` | 100 assets, whatever limit is requested (cron route asks for 50). `more: true` reports a remaining backlog. | Yes. A repeat run returns `{ purged: 0 }`. Concurrent runs use `FOR UPDATE SKIP LOCKED` and never double-delete or double-audit (tested with three parallel runs). | **No.** The route exists, `vercel.json` does not schedule it. Someone must call it or press the admin button. |
| Quote and hold expiry sweep: marks SENT quotes past validity EXPIRED and releases their holds, and marks lapsed HELD reservations EXPIRED | `expireDueQuotes` in `src/modules/quotes/service.ts`, reached through `expireDueHoldsSystem` (`/api/cron/expire-holds`), the admin action and opportunistically on quote reads and writes | `limit` quotes (cron uses 50, hard cap 500) and at most `limit x 4` lapsed holds (hard cap 500) | Yes. Repeat runs converge to zero (tested with nine lapsed holds and limit 1: 4, 4, 1, 0). Concurrent sweeps expire each hold once. | **No** cron schedule. Expiry still happens on reads and writes, so an idle system leaves lapsed rows in HELD until something touches them. Availability checks treat lapsed holds as expired. |

Purge and expiry were checked for unbounded loops and non-idempotent behavior. No code change was needed.

### What is NOT automated

- **No cleanup exists for `rate_limit_window` or `idempotency`.** Expired rows stay forever. Rows are small and keyed by HMAC, so growth is slow, but it is unbounded. `retention-purge.test.ts` asserts this current behavior so a future job has to update this document. Proposal (not built): delete rows whose `expires_at` is past, in batches of a few thousand. Proposed window: rate-limit keys 7 days or less (windows are 24 to 48 hours, expiry is window end plus 24 hours), idempotency records until `expires_at`.
- No job deletes or anonymizes leads, organizations, members, invitations, sessions, verification tokens, outbox rows, delivery events, reports or any financial record.
- Expired sessions are not swept by Keryx code. Expired sessions are refused on read (`policy.ts`), and no code deletes the rows.
- No backup, export or restore automation. Restore is the database provider's (Neon point-in-time restore, not verified here).
- `pg_dump` and `pg_restore` are **not available in this sandbox** (not on PATH, and the `embedded-postgres` package ships only `initdb`, `pg_ctl` and `postgres`). `pnpm db:rehearse` prints `NOT VERIFIED` for the dump and restore step here. It runs that step automatically on a machine with both tools (CI images with PostgreSQL client packages, for example). No dump or restore has been exercised in this project.

## Data classes

Tables from `src/db/schema/*.ts`. "Enforced" means code or a database constraint does something; "Not enforced" means only this document describes the intent. Database triggers named below make rows append-only or immutable, which matters for deletion requests (see the procedure).

### Release A

| Data class | Tables | Contains | Proposed retention (proposal awaiting founder/legal approval) | Enforced by code |
| --- | --- | --- | --- | --- |
| Enquiry leads | `lead` | name, organization, email, phone, brief, consent version and time, UTM fields | Unqualified or inactive leads 12 months from last contact | Not enforced. Consent and source fields are immutable (`lead_immutable_fields`). Contact fields and state are editable. |
| Lead notes | `lead_note` | staff free text | Follows the lead | Not enforced. Append-only (`lead_note_append_only`, no truncate). Rows cannot be edited or deleted without disabling the trigger. |
| Notification outbox | `outbox` | event key, kind, resource id, recipient type, state, provider message id (no addresses or bodies) | Not set in docs/04. Proposed: 90 days after SENT | Not enforced. |
| Rate limit windows | `rate_limit_window` | HMAC of a client key, purpose, counts | 7 days or less | Not enforced (no cleanup). Reads ignore expired windows. |
| Idempotency records | `idempotency` | scope, key, payload hash, stored response | Until `expires_at` (24 hours) | Partly. Reads ignore expired rows and an expired key is taken over on reuse. Rows are never deleted. |
| Audit log | `audit_event` | actor type and id, entity, action, metadata (no PII by policy and by test) | Retain as the accounting and security record; period for the founder and legal to set | Append-only, no truncate, enforced by trigger. No deletion path. |
| Staff and identity | `user`, `staff`, `session`, `account`, `verification` | names, emails, OAuth links, session tokens, verification tokens | Login and session data by configured expiry (sessions 7 days, `SESSION_EXPIRES_IN_SECONDS`). Staff records while employed plus a period set by the founder | Session expiry enforced on read only. No deletion job. `session` and `account` cascade when the `user` row is deleted. |
| Catalog | `site`, `placement`, `readiness_record`, `public_settings` | site and placement details, host approvals and references | While the placement is offered, then as the founder decides | Not enforced. |

### Release B

| Data class | Tables | Contains | Proposed retention (proposal awaiting founder/legal approval) | Enforced by code |
| --- | --- | --- | --- | --- |
| Customer organizations and members | `organization`, `membership`, `invitation` | organization name, member user ids, invited email (`intended_verified_email`), token hash | Organization while a commercial relationship or record-keeping duty exists. Invitations: consumed or expired ones need no long retention (proposed 90 days after expiry). | Not enforced. No invitation cleanup. Revoke sets expiry to the creation time. |
| Inventory and reservations | `inventory_unit`, `reservation` | unit keys, date ranges, hold state | Committed reservations follow the booking. Released or expired holds: proposed 12 months | Expiry of holds enforced (sweep above). No deletion. |
| Quotes | `quote`, `quote_line` | founder-entered prices, scope snapshots, acceptance record, contract reference | As contracts and financial records: retain as required by applicable law, tax and contract (not guessed). Unaccepted quotes: proposed 12 months | Accepted quotes are immutable (`quote_accepted_immutable`, `quote_line_frozen_when_accepted`). Expiry status enforced. No deletion. |
| Bookings | `booking`, `booking_line`, `booking_schedule`, `booking_gate_record`, `booking_activation`, `booking_cancellation` | schedule, gate decisions, activation and cancellation evidence | As contracts and financial records (law and contract, not guessed) | Append-only or immutable by trigger. No deletion. |
| Invoices and payments | `invoice`, `payment_record`, `payment_adjustment` | amounts, payer-supplied payment references, clearance references, decision reasons | Financial records: as required by applicable law, tax and contract (not guessed) | Immutable or state-machine guarded by trigger. No deletion. Payment references are kept out of logs and audit by test. |
| Creative files | `file_asset`, `creative_version` | object key, MIME, size, SHA-256, scan status, rights acknowledgement, review decision | Failed and quarantined uploads: 14 days by default (`CREATIVE_QUARANTINE_RETENTION_DAYS`, range 1 to 365; the docs/04 range is 7 to 30 days). Approved creatives: for the booking plus a period the founder sets | Failed and abandoned uploads purged when the purge route is called (not scheduled). Versions are immutable (`creative_version_immutable`); assets with a version are never purged. Approved asset deletion has no code path. |
| Delivery evidence and reports | `ingestion_batch`, `delivery_event`, `delivery_coverage`, `delivery_device_map`, `delivery_creative_map`, `evidence`, `incident`, `report` | screen log events and counts, coverage, evidence records, incident notes, report snapshots | Operational raw screen logs 90 days, then aggregate after review. Published reports and contract evidence: with the booking record | Not enforced. Raw `delivery_event` rows are never deleted. Published reports are immutable (`report_published_immutable`), evidence and batches append-only or final. |
| Host agreements and statements | `host_agreement`, `settlement`, `settlement_payout` | share basis points, agreement reference, payout method and external reference | As financial and contract records (law and contract, not guessed) | Append-only or guarded by trigger. No deletion. |

Objects (creative bytes) live in the media store, not in PostgreSQL. Only the test adapter exists (`CREATIVE_STORAGE_MODE`). A real private Blob adapter and scanner are not built, so no retention behavior for real stored objects has been exercised.

## Manual data-subject-request procedure (Release B data)

There is no public deletion or export endpoint, by design (docs/04). A request is handled by the founder or a designated ADMIN. This procedure has **not** been rehearsed on real data. Rehearse each step on a restored copy first. Counts and ids only go in tickets and logs, never personal values.

1. **Receive and log.** Record the request date, type (access, correction, deletion, objection), channel and a reference in the founder's request register (not in the application database). Start the response clock that the approved privacy notice promises.
2. **Verify identity.** For a customer member, confirm control of the verified sign-in email by asking them to send the request from the signed-in account's email, or by a staff call-back to a number already on the organization record. Do not accept a request made only by a name or an unverified email. For an organization, require a request from an ADVERTISER_ADMIN member or the contract signatory.
3. **Locate the data** with read-only SQL on a read replica or restored copy where possible. Find `user.id` by verified email. Then follow it:
   - `membership.user_id`, `invitation.intended_verified_email` and `invitation.consumed_by` / `invited_by`
   - `payment_record.reported_by`, `quote.created_by`, `quote.accepted_by`, `creative_version.uploaded_by`, `file_asset.created_by`
   - the organization's `quote`, `booking`, `invoice`, `payment_record`, `file_asset`, `report` rows
   - `lead` rows by `normalized_email` or `phone_e164`, and their `lead_note` rows
   - `audit_event` rows by `actor_id` or `entity_id` (ids only, no PII by policy)
4. **Access request.** Export the person's own data as a reviewed file delivered through a channel the founder approves. Exclude other people's data, staff notes that expose third parties, and anything the founder or legal marks privileged. Do not export raw audit rows wholesale.
5. **Correction.** Update mutable fields only (lead contact fields, organization display name, user name). Immutable records (accepted quotes, invoices, payments, published reports, consent fields, audit) are corrected by a new adjustment or note record, not by editing.
6. **Deletion or anonymization, decide per class with the founder and legal:**
   - *Must be kept:* contracts, accepted quotes, invoices, payment records and adjustments, settlements and payouts, bookings and their gate records, published reports, audit events. The database triggers block UPDATE and DELETE on these. Keep them and tell the requester which categories are retained and why. Do **not** disable triggers to edit or delete them without written founder and legal approval, a database backup and a second person present.
   - *Can usually be deleted or anonymized:* lead contact fields (`name`, `organization`, `normalized_email`, `phone_e164`, `brief`; replace with a fixed placeholder, the immutable consent and source columns stay), unconsumed or expired invitations for the address, creative files that are not part of an approved, retained booking record (delete the object first, then the row), expired sessions and verification tokens for the user, and an inactive member's `user` row once nothing retained still needs its display name. `lead_note` rows are append-only, so notes that contain personal data cannot be edited. They need the documented trigger exception above or stay as a retained record.
   - Revoke the person's access first: set membership to REVOKED (this also ends their sessions through the revocation path) before any deletion.
7. **Record the outcome.** Write one `audit_event` row (for example action `DATA_REQUEST_COMPLETED`, entity type and id, counts of rows changed per table, no personal values) through an ADMIN-approved script. Audit inserts are allowed because the table is append-only, not read-only.
8. **Confirm to the requester**, listing categories deleted, anonymized and retained, with the reason for each retained category.
9. **Backups.** Deleted data remains in provider backups until they age out. State the provider's retention to the requester (to be confirmed with the provider; not verified here).

Known limits: the procedure depends on a founder-approved retention policy and privacy notice that do not exist yet, on legal advice for financial record periods, and on a rehearsed restore. Until then, treat every deletion request as "escalate to the founder".

## Open actions before production

1. Founder and legal approve, change or reject every proposal above.
2. Decide and add a scheduled cleanup for `rate_limit_window` and `idempotency` (small, batch limited), and schedule `/api/cron/purge-creatives` and `/api/cron/expire-holds` (Hobby plans allow daily cron only).
3. Decide retention for `outbox`, invitations, raw `delivery_event` rows and approved creatives, then build the jobs. None exist.
4. Run `pnpm db:rehearse` on a machine with `pg_dump` and `pg_restore`, and a Neon point-in-time restore drill on the preview database.
5. Rehearse the data-subject-request procedure on a restored copy.
