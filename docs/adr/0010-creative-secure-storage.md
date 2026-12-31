# ADR 0010: Creative secure storage (B6)

Status: accepted for B6 (0.17.0). Behind `ENABLE_PILOT_PORTAL` and `CREATIVE_STORAGE_MODE`. Real Vercel Blob and a real malware scanner were NOT exercised.

## Storage port and adapters
- `PrivateMediaStore` is a port in `src/modules/creatives/types.ts`. The service never talks to a vendor directly.
- `CREATIVE_STORAGE_MODE` is `off` (default, fails closed), `test` or `vercel-blob`. `off` makes every creative route answer a typed 503 `STORAGE_DISABLED`. Production requires `vercel-blob` with `BLOB_STORE_ID`, `BLOB_READ_WRITE_TOKEN` and `BLOB_WEBHOOK_PUBLIC_KEY`, and rejects `test`. Preview rejects `test` as well.
- The only adapter is the in-memory test adapter. It throws `TestAdapterInProductionError` unless `APP_ENV` is development or test, the same fail-closed pattern as the email and Turnstile adapters.
- **No Vercel Blob adapter was written.** `@vercel/blob` is not installed, and its private-store and client-upload API could not be verified from installed typings. The API was not guessed. With `vercel-blob` selected the runtime resolves to no adapter and routes answer 503 `STORAGE_DISABLED`. Writing the adapter is a follow-up that needs the package and a real store.

## Upload and token model
- A portal member with `ADVERTISER_ADMIN` (viewer denied) asks for an upload token for one of their own bookings (organization match, uploadable state, not cancelled or completed; a foreign booking is 404). The server creates a `file_asset` in UPLOADING with an opaque random storage key, scoped to the organization.
- The token is an HMAC-signed, short-lived bearer scoped to one asset and key (`CREATIVE_UPLOAD_TOKEN_TTL_SECONDS`, default 600, range 60 to 900). Bytes go directly from the client to storage, never through a Vercel Function (in test mode, the test-only route `PUT /api/v1/portal/assets/:id/test-upload`, which answers 404 outside the test adapter).
- Test-mode token secret is derived from `RATE_LIMIT_HMAC_SECRET`, or a random per-process value when absent.
- Declared type and size are checked against the allowlist before the token is issued: JPEG and PNG up to 10 MB. Rights acknowledgement is required at token request and at completion.
- **Booking binding gap:** `file_asset` has no booking column. Completion takes the booking id from the route, so any own, uploadable booking of the same organization is accepted. A column would need a migration and is not added here.

## Completion, inspection and MP4 refusal
- Completion confirms the object exists, reads the size, checks magic bytes, decodes real dimensions with an in-repo JPEG and PNG header parser (no new dependency), and computes SHA-256. It rejects size or type mismatch, SVG, HTML, polyglot, truncated and zero-byte input.
- **MP4 is refused.** No reliable inspection path exists in a compact monolith without a worker. `CREATIVE_ALLOW_MP4=true` fails env validation. MP4 stays an offline, controlled vendor process (design.md).
- A `creative_version` row is created only after inspection passes (its sha256 is NOT NULL and rows cannot be deleted). Failed uploads are `file_asset` REJECTED with the object deleted and no version row.

## Quarantine, scan gate and audited override
- `MalwareScanner` is a port. Adapters: `test` (detects the EICAR string) and an explicit "scanner not configured" state.
- A clean scan moves the asset to VERIFIED and the version to IN_REVIEW. An infected result rejects the asset. With the scanner not configured the asset stays QUARANTINED (scan NOT_SCANNED) and the version QUARANTINED. Nothing is released by default.
- An admin may release an asset with `POST /api/v1/admin/creatives/:id/scan-override` with a reason. The service re-verifies the SHA-256, and the override (who, when, reason) is stored on the asset and audited. The database repeats the rule (`file_asset_scan_gate_check`: a CREATIVE asset is VERIFIED only with scan CLEAN or an override).
- Real malware scanning was not exercised. The founder must choose a scanner (see `docs/release-b-readiness.md`).

## Versions, review and rights
- `creative_version` rows are immutable except status and decision fields (migration 0003 trigger). Each upload is a new version. Statuses: UPLOADED, QUARANTINED, IN_REVIEW, APPROVED, REJECTED, SUPERSEDED.
- Review (`POST /api/v1/admin/creatives/:id/review`) needs a VERIFIED asset, `expectedVersion`, and a SHA-256 re-check. Approval needs a regulatory clearance reference (the admin types `NOT_APPLICABLE` when none applies) and the rights acknowledgement. Rejection needs a reason.
- Approval supersedes the previous APPROVED version in the same scope (booking-wide when no line is set) and repoints `booking_line.current_approved_creative_id`. A newer clean upload supersedes older IN_REVIEW versions in scope.
- `expires_at` exists on `creative_version` but is not set by any code path. Expiry policy awaits a founder decision.

## Downloads
- `GET /api/v1/portal/assets/:id` serves owning organization members only, and VERIFIED assets only. Staff use `GET /api/v1/admin/creatives/:id/download`. A foreign organization gets 404. Unverified, quarantined, rejected and uploading assets return no bytes.
- The service streams from the same origin with `Content-Type` from the verified type, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, a sandbox CSP, `Content-Disposition: attachment` (inline only with `?inline=1` for JPEG and PNG) and a fixed filename `creative-<assetId>.<ext>`. The SHA-256 is re-checked before serving. No permanent public URL exists. Audit rows carry ids only.

## Retention and purge
- Failed or abandoned uploads and quarantine-failed assets become purgeable after `CREATIVE_QUARANTINE_RETENTION_DAYS` (default 14, range 1 to 365). **The default is a proposal from docs/04 awaiting founder approval.**
- Purge (`POST /api/v1/admin/creatives/purge` and `GET /api/cron/purge-creatives`, 404 unless the flag and `CRON_SECRET` are set, constant-time bearer check) is bounded, idempotent and returns counts only.
- **Limit:** only UPLOADING and REJECTED CREATIVE assets past `retention_until` with no `creative_version` row are deleted. Versions are undeletable, so a quarantined asset that has a version is never purged. The founder must decide how to handle those.

## B5 gate replacement
- `creativeApprovedForBooking` passes only when every booking line (or a booking-wide version) has a current APPROVED `creative_version` whose asset is VERIFIED.
- The B5 audited manual creative record is **deprecated**. It stays only while `CREATIVE_STORAGE_MODE=off`. When the mode is not `off`, manual records are ignored and recording one is refused with `INVALID_TRANSITION`. `CREATIVE_MODULE_AVAILABLE` was removed.

## Authorization, audit and tests
- Services re-check authorization in their own transaction. Portal routes need the flag (404 before any read) and a portal member. Admin routes need active ADMIN, same-origin and rate limits. Audit rows are written in the same transaction and carry no PII, tokens or file bytes.
- The runtime role needs no new privilege (no new tables; migration 0008 only adds columns). Integration tests run on PostgreSQL 17 and 18.

## Consequences
- With test adapters the B6 flow is proven end to end. Real Blob storage, real scanning, MP4 and the portal pages (B7) are not.
