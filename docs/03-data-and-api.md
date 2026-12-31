# Data model, authorization and API contracts

## Conventions
PostgreSQL (Neon), Drizzle migrations, UUID primary key default gen_random_uuid() except auth library IDs (use library's selected text/UUID types consistently), timestamptz created_at/updated_at and integer version on mutable rows; timestamps UTC. Local full-day booking date range [start_date, end_date) using date values interpreted Africa/Accra. UI date picker shows inclusive last day and normalizes to exclusive next day; API is explicit. Money = nonnegative bigint/integer pesewas (GHS 300 = 30000), never JS floating point; use string in JSON for safe bigint transport, currency code GHS. Percent share basis points (20% = 2000). Nullable unknown values rather than fabricated defaults. Foreign key integrity, check constraints, unique indexes on normalized email/ref, state/date/unit lookups, paginated queries with bounded page size (max 100). Public UUIDs not security; require role/object scope. Minimize PII; no card data. Explicit DTOs, avoid SELECT * into UI. No soft-deletion bypass: active records filtered; financial/evidence retention governed by policy.

## Conceptual ERD (phase labels)
```mermaid
erDiagram
 USER ||--o| STAFF : "role A"
 USER ||--o{ MEMBERSHIP : "B"
 ORGANIZATION ||--o{ MEMBERSHIP : "B"
 LEAD ||--o{ LEAD_NOTE : "A"
 SITE ||--o{ PLACEMENT : "A"
 SITE ||--o{ READINESS_RECORD : "A"
 PLACEMENT ||--o{ INVENTORY_UNIT : "B"
 ORGANIZATION ||--o{ QUOTE : "B"
 QUOTE ||--o{ QUOTE_LINE : "B"
 QUOTE ||--o| BOOKING : "B"
 BOOKING ||--o{ BOOKING_LINE : "B"
 BOOKING_LINE ||--o{ RESERVATION : "B"
 INVENTORY_UNIT ||--o{ RESERVATION : "B"
 BOOKING ||--o{ CREATIVE_VERSION : "B"
 BOOKING ||--o{ INVOICE : "B"
 INVOICE ||--o{ PAYMENT_RECORD : "B"
 BOOKING_LINE ||--o{ EVIDENCE : "B"
 BOOKING_LINE ||--o{ DELIVERY_EVENT : "B"
 PLACEMENT ||--o{ INCIDENT : "B"
 BOOKING ||--o{ REPORT : "B"
```
Auth provider table names/IDs follow stable Better Auth schema. No unnecessary duplication of auth identity. B entities not migrated or implemented during A unless a specifically reviewed shared migration is required.

## Release A tables and invariants
| Table | Fields (minimum) and constraints |
|---|---|
| auth user, session, account, verification | Better Auth-managed; verified email, sessions, configured provider; use documented adapter-generated schema |
| staff | user_id PK FK, role ADMIN or OPERATOR (OPERATOR future, only ADMIN implemented initially), active, created_by nullable, created_at; owner script explicitly inserts ADMIN after verified identity |
| lead | id, reference UNIQUE random non-identifying e.g. KX-7M9QT4V2 (collision retry), type ADVERTISER/HOST, state, name, organization, normalized_email nullable, phone_e164 nullable, channel_preference, product_interest, area, placement_id FK nullable, requested_start/end date nullable paired, budget_range enum nullable, brief text, host fields (category, type, equipment/hours description, self-reported authority), source/utm constrained keys, consent_version, consent_ack_at, marketing_opt_in_at nullable, assigned_staff_id nullable, follow_up_at nullable, created_at/updated_at/version; check email or phone and dates both null or valid |
| lead_note | id, lead_id, author_staff_id, body <=4000, created_at; append-only; note contains minimal relevant operational data |
| site | id, internal_name, public_title, slug UNIQUE, type context (commercial building/venue), area, city, private address/contact fields optional, public_address nullable, lat/lng nullable only with approval for publishing, lifecycle DRAFT/READY/PAUSED/ARCHIVED, published_at, version; site agreement/status fields private |
| placement | id, site_id, public_slug UNIQUE, format WALL/SCREEN, public_title, public_summary, photo_asset_ref (published approved asset only), dimensions (width_mm/height_mm or resolution_px + orientation validated by format), operating_hours_spec (structured weekdays/windows; required for screen), capacity (1 for wall, 8 proposed sellable screen, 2 host default; actual approved), creative_spec_public, price_pesewas nullable, price_publish_approved boolean default false, currency GHS, state DRAFT/READY/PAUSED/ARCHIVED, published_at nullable, readiness_verified_at nullable, readiness_valid_until nullable, version; check format-specific fields, 0<=capacity |
| readiness_record | id, site_id, placement_id optional, requirement_type RIGHTS/OWNER_AUTHORITY/MMDA_APPROVAL/ROAD_CLEARANCE/SAFETY/INSURANCE/etc, status VERIFIED/NOT_REQUIRED/PENDING/EXPIRED/REVOKED, private reference/notes, verified_by, verified_at, valid_until nullable if genuinely no expiry, reason for NOT_REQUIRED; unique current row per site/placement requirement or append history with active constraint. Publish only complete applicable checklist + non-expired rights/approval + real approved media/specs and explicit staff sign-off. |
| public_settings | singleton managed admin values, verified contact, allow_price display, founder content/terms version; no credentials, no global bypass readiness |
| outbox | id, event_key UNIQUE, kind, resource_id, recipient_type, state PENDING/PROCESSING/SENT/FAILED, attempt_count, next_attempt_at, lease_until, provider_message_id nullable, last_error_code only, created_at; reference contact on send rather than duplicate sensitive payload. Admin UI: `/admin/outbox` (status filter, manual retry of FAILED or stuck PENDING rows, no addresses or message text), notification status on the lead page and list, overview counters with a pending over 30 minutes alert. Delivery runs right after the lead commits, then by retry or the optional cron. |
| idempotency | scope+key UNIQUE, payload_hash (canonical body excluding captcha/honeypot), response_code, response_json minimal, expires_at, created_at; no raw personal payload; 48h suggested; release old keys policy |
| rate_limit_window | HMAC(normalized source identifier) + purpose + window_start UNIQUE, count, expires_at; short expiry, atomic upsert |
| audit_event | id, actor_type USER/SYSTEM, actor_id nullable, entity_type/id, action, safe metadata allowlist, request_id, occurred_at; append-only, log no raw PII or secrets |

State/check details: lead transition table in A design. Listing gate requires both site and placement ready, approval/rights/insurance/safety where applicable, valid publication consent/specs, exact capacity, any required clearance verified. "Not required" must be explicit with recorded reason, not default. If approval expires today, apply local date/time and defined expiry semantics; fail closed when validity unknown. For a public paused listing, hide by default; no "available" claim. Readiness internal notes not public. Archive by policy, don't delete referenced rows.

## Release B tables (additive)
| Table | Key columns and constraints |
|---|---|
| organization | id, display_name, billing_name, billing_contact, owner_verified_by, lifecycle; never expose internal accounting contact publicly |
| membership | organization_id + user_id UNIQUE, role ADVERTISER_ADMIN / ADVERTISER_VIEWER, status ACTIVE/REVOKED, created_at; explicit active membership required per request |
| invitation | id, org_id, intended_verified_email, nonce_hash UNIQUE, expires_at, consumed_at, invited_by; one-use, short expiry; consume only authenticated verified matching email, transactional membership; no admin elevation |
| inventory_unit | id, placement_id, unit_key UNIQUE per placement (WALL-1, PAID-01…08; reserve HOST-01/02 as distinct non-sellable units), sellable flag, active_from/to, operational_state; all units for wall exclusivity and per-slot screens |
| quote | id, lead_id, org_id, reference UNIQUE, status DRAFT/SENT/ACCEPTED/DECLINED/EXPIRED/WITHDRAWN, version, valid_until, conditional boolean, currency, amount subtotal/tax/total snapshot integers, accepted_at/by, private terms_version and contract/evidence ref; quote amendments create revision, no mutating accepted totals |
| quote_line | id, quote_id, placement_id nullable only for conditional prospect, format, start/end, qty, media unit/rate, production/media/tax/discount breakdown, amount_pesewas, currency, scope_snapshot, allocation rationale; one sellable screen slot per line for pilot or expand quantity deterministically |
| booking | id, quote_id UNIQUE, org_id, ref UNIQUE, status CONFIRMED/SCHEDULED/LIVE/COMPLETED/CANCELLED, start/end derived from lines, confirmed_at, created_by, version; quote accepted is prerequisite; separate payment/creative statuses; draft quote not booking; cancellation reason and effective time |
| booking_line | id, booking_id, quote_line_id UNIQUE, placement_id, start/end date, booked_qty, rate/tax/media snapshot, schedule/loop/operating hours snapshot, current_approved_creative_id nullable; immutable after confirmation except reviewed amendment |
| reservation | id, inventory_unit_id FK, quote_line_id nullable, booking_line_id nullable, start_date/end_date, state HELD/COMMITTED/RELEASED/EXPIRED, hold_expires_at nullable, created_at; active rows are exclusive by unit+range; HELD owns quote_line, COMMITTED owns booking_line; check constraints; change via service only |
| creative_version | id, booking_id, booking_line_id optional, version_no per scope UNIQUE, file_ref, sha256, mime, dimensions/duration, status UPLOADED/QUARANTINED/IN_REVIEW/APPROVED/REJECTED/SUPERSEDED, uploader, decision_by/at, rejection_reason, rights_ack_at, regulatory_clearance_ref private; review only authorized admin, immutable bytes |
| file_asset | id, org_id nullable for private admin assets, category, storage_key UNIQUE, mime, size, sha256, access PRIVATE/PUBLIC, status UPLOADING/QUARANTINED/VERIFIED/REJECTED, created_by, verified_at; key opaque; do not trust content type or filename |
| invoice | id, booking_id, reference UNIQUE, terms/tax snapshot, subtotal/tax/total minor units, currency, state ISSUED/VOID; payment status derived from verified payments minus approved adjustments/refunds; invoice file optional private, corrections as adjustments not overwrite |
| payment_record | id, invoice_id, method BANK/MOMO, reference UNIQUE by method/provider (normalized, verified), amount, currency, reported_at, verified_by/at, state REPORTED/VERIFIED/REJECTED/REVERSED; no receipt/card/secrets beyond necessary ref; refund/credit record linked with authorized reason and audit |
| delivery_event | id, source_system, external_event_id UNIQUE within source+device, placement_id, booking_line_id, creative_version_id, source device_ref, started_at, completed_at, duration_ms, outcome, ingestion_batch_id, validated_at; only completed matched authorized plays count; raw logs retained by defined policy |
| evidence | id, booking_line_id, file_asset_id, kind WALL_POSTED/WALL_INSPECTION/WALL_REMOVED/SCREEN_REPORT, captured_at, location verification method, reviewed_by, status; consent/rights, no identifiable bystanders if possible |
| incident | id, placement_id, opened_at, resolved_at, cause, affected contract interval, state OPEN/RESOLVED, response, makegood/credit decision nullable, audit |
| report | id, booking_id, version, period, generated_at, source/coverage metadata, metrics snapshot, status DRAFT/APPROVED/PUBLISHED, private file optional; published immutable revision; customer sees own org only |
| settlement | id, site_id, period, contract share_bps snapshot, attributable verified media receipts net of refunds (exclude tax/production), allocation method, amount due, status DRAFT/APPROVED/PAID, manual paid ref; unique site+period+revision; audit |
 
B1 implementation notes (migrations 0002 and 0003; columns beyond the table above, and choices where the table is open):
- `invitation.role` records the membership role the invite grants. `organization.lifecycle` is ACTIVE/SUSPENDED/ARCHIVED. `quote` gains `revision` and `supersedes_quote_id` for amendments, and `created_by`. `creative_version` references `file_asset_id` (with `sha256`/`mime` copied for immutability) instead of a free `file_ref`. `report.revision` is the report revision from "version"; `version` stays the optimistic-lock counter. `payment_record` has `provider`, `normalized_reference` and `decision_reason`. B5 (migration 0006) adds `payment_record.clearance_ref`, `reversed_by` and `reversed_at`, the append-only table `payment_adjustment` (refund or credit linked to a VERIFIED payment, never above the verified amount) and a unique index allowing one ISSUED invoice per booking. Payment status is derived, never stored (ADR 0009). B5 part 2 (migration 0007) adds `booking_schedule` (free text schedule readiness), `booking_gate_record` (append-only manual creative approval and report exception records), `booking_activation` and `booking_cancellation` (append-only), `incident.resolved_by`, and the database booking state machine and incident guards.
- COMMITTED reservations own `booking_line_id` only; converting a HELD row sets `quote_line_id` to null in the same UPDATE, so there is no gap. Provenance stays on `booking_line.quote_line_id`.
- Payment reference uniqueness is per method, upper-cased provider and normalized reference, ignoring REJECTED rows. `delivery_event.booking_line_id` and `creative_version_id` are nullable until matched. `settlement` and `report` use `period_start`/`period_end` dates.
- Database enforced: exclusion constraint, sellable-unit guard, accepted quote and line immutability, booking requires an accepted non-conditional quote of the same organization, booking line immutability (only the approved creative pointer moves), creative bytes, invoice amounts and final VOID, invoice totals equal to the accepted quote, no VOID while payments are REPORTED or VERIFIED, the payment record state machine (REPORTED to VERIFIED or REJECTED, VERIFIED to REVERSED, final REJECTED and REVERSED, frozen amount, reference and verification evidence), the append-only refund ledger capped at the verified payment, published report revisions.

B10 implementation notes (migration 0012, `src/modules/settlements`, `src/modules/renewals`; ADR 0013):
- `host_agreement` is append-only and versioned per site, with no default share. `settlement_payout` is append-only. `settlement` gains agreement, supersedes, input hash, calculator version and snapshot; approved and paid rows are frozen by trigger.
- Commands: POST/GET `/api/v1/admin/settlements`, GET `/settlements/preview`, GET/PATCH (recompute) `/settlements/:id`, POST `/:id/approve`, `/:id/record-payout`, `/:id/revision`, GET `/:id/download?format=html|csv`, GET/POST `/sites/:id/agreements`, POST `/leads/:id/renewal-quote`. All answer 404 with the flag off.
- A renewal quote references the renewal lead through `quote.lead_id`; the lead's `source_booking_id` is the previous booking.

B3 implementation notes (migration 0004, `src/modules/inventory`; no table or column changes):
- Capacity editor (admin only). WALL: exactly one sellable `WALL-1`. SCREEN: the founder's actual approved `paidCount` sellable `PAID-01..NN` (1 to 32) and `hostCount` never sellable `HOST-01..MM` (0 to 8). Counts and both dates are explicit input with no defaults. The 8 paid, 2 host and 100 second loop in this document are illustrative only.
- Window: `active_from` (first active day) and `active_to` (exclusive, stored) are Africa/Accra dates. The editor takes the inclusive last day and stores last day + 1. Accra is UTC+0, so the UTC date is the Accra date.
- Keys are stable. Reducing capacity retires the highest keys (`RETIRED`, not sellable). Raising it reactivates retired keys before creating new ones. Units are never deleted by the service, and the `ON DELETE RESTRICT` foreign key stops deleting any unit with reservation history.
- Fail closed. Creating, reactivating, making sellable or widening needs the commitment gate: site and placement READY and published, cached expiry in the future, and the A publish gate (`evaluatePublishReadiness`) with every required approval verified and unexpired, or not required with a reason. Failures return `INVENTORY_BLOCKED` (409) with the missing items. Reductions are always allowed unless blocked below. `isPlacementEligibleForCommitments(placementId, now)` is the same gate for later reservation code, and `approvalsExpiringWithin(days, now)` lists verified approvals about to expire.
- Refused with `RESERVATION_CONFLICT` (409): retiring, pausing, making non-sellable or shrinking the window of a unit that has a HELD or COMMITTED reservation not wholly in the past (`end_date` after today) that the change would not serve. The service checks this under row locks (placement, then units). Trigger `inventory_unit_guard` (migration 0004) enforces the same rule for any other writer, and locks the unit row first so it waits for an in-flight reservation insert (which holds the unit `FOR SHARE`).
- `placement.capacity` (the public screen count) is not changed by the editor. Audit actions: `INVENTORY_CAPACITY_SET` (entity placement) and `INVENTORY_UNIT_UPDATED` (entity inventory_unit) with counts, unit key, state and dates only.

B4 implementation notes (migration 0005, `src/modules/quotes`, `src/modules/reservations`):
- New `quote` columns: `hold_duration_hours` (default 48, CHECK 1 to 720, set per quote by the founder), `sent_at`, `closed_at`, `closed_reason`, `acceptance_received_at`, `acceptance_note`. Written acceptance proof is `terms_version`, `contract_ref` and `acceptance_received_at` entered by an admin (plus the existing `accepted_at` and `accepted_by`). Unique index `quote_supersedes_key` allows one successor per revision. CHECK `quote_closed_check` ties DECLINED, EXPIRED and WITHDRAWN to `closed_at` (and a reason for DECLINED and WITHDRAWN).
- Triggers: `quote_state_machine` (DRAFT to SENT or WITHDRAWN, SENT to ACCEPTED, DECLINED, EXPIRED or WITHDRAWN; DECLINED, EXPIRED and WITHDRAWN can never become ACCEPTED; terms are frozen once the quote leaves DRAFT; `lead_id` and the closing and acceptance fields stay writable) and `quote_line_draft_only` (lines change only while the parent quote is a DRAFT). An amendment is a new `quote` row with `supersedes_quote_id`; prices are cleared and re-entered. No default price, no catalog price and no tax calculation exist: every amount and the tax label are typed per line, and the amount identity is media + production - discount + tax in integer pesewas (bigint strings in JSON, currency GHS).
- Dates are Africa/Accra date-only values with an exclusive end. A line without a placement or with a placement that is not eligible for commitments is conditional (`subject to approvals and site availability`); a conditional quote never holds, never confirms and never creates a booking.
- Reservation routes: `POST /api/v1/admin/quotes/[id]/hold`, `/release`, `/confirm` (optional `Idempotency-Key`; a replay returns the first result with `Idempotent-Replay: true`), `POST /api/v1/admin/quotes/expire-due` (counts only), `POST /api/v1/admin/quotes/[id]/amend` and `/link`, `GET /api/v1/admin/availability` (indicative only) and `GET /api/cron/expire-holds` (404 unless `CRON_SECRET` is set, constant-time bearer, bounded batch, counts only, no `vercel.json` entry). Typed errors: `AVAILABILITY_CONFLICT` (409, with an alternate-enquiry hint), `HOLD_REQUIRED` (409), `IDEMPOTENCY_CONFLICT` (409), `INVENTORY_BLOCKED` (409), `VERSION_CONFLICT` (409).
- Confirm converts the HELD rows to COMMITTED in place (booking_line_id set, quote_line_id and hold_expires_at cleared) and creates one booking with line snapshots. Since B5 it also issues exactly one invoice in the same transaction (snapshot of the accepted quote totals, terms and tax labels; ADR 0009). Release and withdrawal free only HELD rows; booking cancellation is B5. Staff pages are `/admin/quotes`, `/admin/quotes/new` and `/admin/quotes/[id]`. Design record: `docs/adr/0008`. B5 staff pages: `/admin/bookings`, `/admin/bookings/[id]` and `/admin/incidents` call the same services as the routes through server actions (`docs/adr/0009`).

Schema includes private readiness docs and device mappings when actual CMS selected. Quote accepted with no inventory is NOT confirmed; conditional quote never holds/creates booking before eligibility. Existing lead is linked to organization on qualification; do not auto-merge by contact or expose another organization's lead. Use explicit owner linking with audit.

### Critical reservation algorithm (B)
The DB, not UI, is the arbiter. Each wall has exactly one sellable unit; each screen has one unit per confirmed paid slot with host units non-sellable. A slot is booked for full local-date period, not arbitrary time auctions. Days [start, end) permit adjacent reservations; overlapping HELD/COMMITTED rows for same unit impossible, including concurrent requests. Use raw migration after reservation enum/table creation, e.g.:
```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE reservation ADD CONSTRAINT reservation_positive_range
  CHECK (end_date > start_date);
ALTER TABLE reservation ADD CONSTRAINT reservation_active_exclusion
  EXCLUDE USING gist (
    inventory_unit_id WITH =,
    daterange(start_date, end_date, '[)') WITH &&
  ) WHERE (state IN ('HELD','COMMITTED'));
```
Test extension on actual provider before B. Use same transaction for all lines, sort inventory unit IDs / placements consistently, lock relevant unit rows FOR UPDATE, recheck site readiness and quote validity, mark due expired HELD as EXPIRED under lock, choose available **sellable** units; insert all holds with owner IDs and explicit UTC expiry; on SQLSTATE 23P01 or insufficient capacity rollback all and return 409 AVAILABILITY_CONFLICT. Retry a bounded number on serialization/deadlock errors with safe idempotency. Do not use NOW() in exclusion predicate; expire explicitly on read/write and job. Holds block until released/expired; no public checkout. Hold duration proposed 48h, configure by quote. Confirm only if unexpired and linked to accepted quote; atomically create booking + line snapshots and convert existing hold(s) into COMMITTED without gap, verify quantity. If hold expired, require new availability/quote confirmation; never silently reserve new dates. Never delete committed rows; cancel releases only future effective period under transaction with audit/amendment (split range to retain historical consumed period where relevant); never free delivered dates. Recheck readiness before schedule/live; pause incidents without erasing commitment. Concurrent acceptance same quote constrained unique quote_id; return existing booking on idempotent repeat.

### State machines
Quote: DRAFT→SENT→ACCEPTED or DECLINED/EXPIRED/WITHDRAWN, conditional accepted remains no booking until new eligible quote/terms. Admin records written acceptance with proof; portal acceptance optional not required initially.
Booking: CONFIRMED (accepted eligible quote and commit) → SCHEDULED (cleared full required payment, approved creative, valid approvals, device/schedule confirmed) → LIVE (actual activation confirmation, within contracted dates) → COMPLETED (end and report/evidence approved); CANCELLED via authorized action and explicit reason/financial handling. No auto-live merely from date. If site approval/power outage fails, log incident, pause playback/public listing, show blocked indicator; next transition blocked until resolved. Payment status computed (UNPAID/PARTIAL/PAID/REFUNDED), not mutable field set by client. Creative approvals explicit per relevant line/version, all lines checked. Report published only after staff verifies scope/source and no customer overclaim. Staff can correct via new revision, log all actions.

## Authorization matrix
| Capability | Anonymous | ADMIN | Active advertiser member (B) |
|---|---|---|---|
| Approved catalog, public pages | read | read | read |
| Public enquiry | create gated | create | create gated |
| Lead, site draft, approvals, audit, exports/settings | none | scoped management | none |
| Quote, booking, payment review, schedule, evidence, report publish | none | management B | read own org only; view published reports |
| Creative submit / renewal request | none | approve/reject | own active org ADMIN only; viewer read |
| Invite membership | none | explicit invite/revoke B | no self-enrolment |
| Private asset download | none | authorized job-related | own org plus explicit allowed scope only |
| Outbox / device webhook / cron | none | manual retry | none (service auth distinct) |

All policy checks in service; no trusting client org_id, owner role or account from query. A only ADMIN; other staff roles rejected until matrix defined. For foreign org resource, return 404 (no existence disclosure) consistently. Active membership lookup per request and filters on ownership in SQL. No cache private responses.

## API contract
Use /api/v1 prefix for app endpoints, /api/auth/[...all] provider route excluded. JSON success shape { "data": ..., "requestId": "..." }; error { "error": { "code": "VALIDATION_ERROR", "message": "Review the fields", "fields": {"email":"Provide email or phone"} }, "requestId":"..." }. No secret/DB errors. HTTP 200/201/204, 401 no session, 403 role/CSRF, 404 absent/foreign resource, 409 conflict or stale version, 422 validation, 429 rate limit + Retry-After, 503 temporary failure; 400 malformed JSON. GET reads paginated with cursor (opaque ID/created sort) and server bounds. All write handlers parse body schema + auth/role + origin for session cookie; public captcha and rate. Mutations accept expectedVersion where mutable and Idempotency-Key for create/confirm/payment/report import. Request IDs random. URLs never include email/phone; no raw body logs.

### A endpoints (required)
| Method path | Input/behavior | Access |
|---|---|---|
| GET /api/v1/placements?format=&area=&cursor= | Public DTO only: id, slug, format, title, area, media photo, dimensions, operating summary, indicative price optional, availability message; gate each read | public |
| GET /api/v1/placements/:slug | Eligible placement fields + CTA; 404 otherwise | public |
| POST /api/v1/leads | type, name, organization, email?, phone?, channel?, interest?, hostType?, venueCategory?, area, placementId?, preferredStart?, preferredEndExclusive?, budgetRange?, brief?, authority?, privacyVersion, privacyAcknowledged, marketingOptIn, utm?, captchaToken, honeypot; Idempotency-Key header | public when enabled |
| GET /api/v1/admin/leads?state=&type=&search=&cursor= | controlled filters | ADMIN |
| GET /api/v1/admin/leads/:id | private lead + notes/history | ADMIN |
| PATCH /api/v1/admin/leads/:id | expectedVersion, permitted state/assignment/followup/reason | ADMIN |
| POST /api/v1/admin/leads/:id/notes | body | ADMIN |
| GET /api/v1/admin/leads/export | same filters, capped CSV, audit | ADMIN |
| GET/POST /api/v1/admin/sites | list/create validated draft | ADMIN |
| GET/PATCH /api/v1/admin/sites/:id | draft/readiness update, version | ADMIN |
| POST /api/v1/admin/sites/:id/placements | format-specific draft | ADMIN |
| PATCH /api/v1/admin/placements/:id | version + allowed public fields/rate/state only | ADMIN |
| POST /api/v1/admin/placements/:id/publish or /unpublish | explicit action, version+reason, readiness recheck | ADMIN |
| GET /api/v1/admin/outbox; POST /api/v1/admin/outbox/:id/retry | manual ops | ADMIN |
| GET/PATCH /api/v1/admin/settings | public config only, version | ADMIN |
| GET /api/cron/outbox | bounded batch, constant-time bearer check; optional | service |
Better Auth's own route; no public staff signup. Server components may call same services rather than internal HTTP; all policy invariant applies.

Example A POST (fake values for testing only, do not seed prod):
```json
{"type":"ADVERTISER","name":"Test Applicant","organization":"Example Test Brand","email":"test@example.test","interest":"SCREEN","area":"Adenta","preferredStart":"2027-02-01","preferredEndExclusive":"2027-03-01","budgetRange":"UNSURE","privacyAcknowledged":true,"privacyVersion":"v1","marketingOptIn":false,"brief":"Seeking an introductory campaign","captchaToken":"TEST_ONLY"}
```
Response 201: {"data":{"reference":"KX-7M9QT4V2","received":true},"requestId":"..."}; replay same status/body/reference, no endpoint for anonymous lead retrieval. Never call a lead a reservation.

### B endpoint additions (quotes and reservations built in B4; the rest deferred)
| Method path | Purpose |
|---|---|
| GET/POST /api/v1/admin/organizations; POST /api/v1/admin/organizations/:id/invite | owner creates verified customer/invite |
| POST /api/v1/portal/invitations/accept | authenticated verified-email transactional redemption |
| GET/POST/PATCH /api/v1/admin/quotes [/:id] | draft/snapshot quote, permitted transitions |
| POST /api/v1/admin/quotes/:id/send | send/store manual quote and eligible hold (optional); conditional no hold |
| POST /api/v1/admin/quotes/:id/hold | atomic all-line eligible reservation; expiry returned |
| POST /api/v1/admin/quotes/:id/confirm | written acceptance check, hold conversion, booking+invoice |
| GET /api/v1/admin/availability | bounded date query: indicative; actual reservation transaction definitive |
| GET /api/v1/admin/bookings [/:id]; POST /api/v1/admin/bookings/:id/transition | explicit allowed state action, expectedVersion, preconditions |
| POST /api/v1/admin/invoices/:id/payments; POST /api/v1/admin/payments/:id/verify | record & verify external bank/MoMo; no money movement |
| POST /api/v1/portal/bookings/:id/creative/upload-token; POST .../creative/complete | own membership, constrained key/MIME/size, finalize quarantined |
| POST /api/v1/admin/creatives/:id/review | approve/reject version + reason/rights |
| POST /api/v1/admin/delivery/import | validated bounded CSV/JSON, source mapping, dry run then import idempotent |
| POST /api/v1/admin/bookings/:id/evidence; POST /api/v1/admin/placements/:id/incidents | private evidence/incidents |
| POST /api/v1/admin/bookings/:id/reports; POST /api/v1/admin/reports/:id/publish | real data, immutable version and source coverage |
| GET /api/v1/portal/bookings [/:id]; GET /api/v1/portal/bookings/:id/reports | own org only; approved content |
| GET /api/v1/portal/assets/:id | own org authorized approved downloadable file; signed short-lived URL or secure stream |
| POST /api/v1/portal/bookings/:id/renewal | create linked lead, idempotent |
| GET/POST /api/v1/admin/settlements [/:id] | draft manual host statement + approved paid marker |
**B6 implementation notes (0.17.0):** creative routes are `POST /api/v1/portal/bookings/:id/creative/upload-token`, `POST .../creative/complete`, `GET /api/v1/portal/assets/:id` (VERIFIED only, owning organization, same-origin stream), admin `GET /api/v1/admin/creatives`, `POST .../creatives/:id/review`, `POST .../creatives/:id/scan-override`, `GET .../creatives/:id/download`, `POST .../creatives/purge`, and `GET /api/cron/purge-creatives`. Migration 0008 adds scan, override and retention columns to `file_asset` and rights text version and `expires_at` to `creative_version`. Migration 0009 (0.17.1) adds `file_asset.booking_id` and `booking_line_id`, bound at token time and matched at completion (ADR 0010). `CREATIVE_STORAGE_MODE=off` answers 503 `STORAGE_DISABLED`.

**B7 implementation notes (0.18.0):** `GET /api/v1/portal/bookings` (optional `?organization=<id>`, validated against own memberships; `selectionRequired` when several and none chosen), `GET /api/v1/portal/bookings/:id` and `POST /api/v1/portal/bookings/:id/renewal` (ADVERTISER_ADMIN, LIVE or COMPLETED, `Idempotency-Key`, 5 per 15 minutes). Responses are explicit DTO allowlists (ADR 0011). Migration 0010 adds `lead.source` and `lead.source_booking_id`. `GET .../reports` was added in B9.

**B9 implementation notes (0.19.0):** migration 0011 adds `ingestion_batch`, `delivery_coverage`, `delivery_device_map`, `delivery_creative_map` and `evidence.rejection_reason` and `rights_ack_at`. Admin routes (ADMIN unless noted, `STAFF` can read): `POST /api/v1/admin/delivery/import` (dry run or apply, preview token), `GET /api/v1/admin/delivery/batches`, `GET` and `POST /api/v1/admin/delivery/mappings`, `POST .../mappings/:id/deactivate`, `GET /api/v1/admin/bookings/:id/delivery`, `POST .../bookings/:id/evidence/upload-token`, `POST .../bookings/:id/evidence`, `POST /api/v1/admin/evidence/:id/review`, `GET /api/v1/admin/evidence/:id/download`, `POST /api/v1/admin/bookings/:id/reports`, `POST /api/v1/admin/reports/:id/publish`. Portal: `GET /api/v1/portal/bookings/:id/reports` and `.../reports/:reportId/download?format=html|csv` (own PUBLISHED only). Decisions: ADR 0012.

Admin endpoints ADMIN; portal membership scoped as table. Specific schemas derive required columns and transitions; return safe DTOs, never accept direct price/payment/creative state from applicant. For large upload send directly to storage with scoped token; private signed URLs short expiry, no log. Webhooks if later adopted separate signed/idempotent service endpoints. No fake API endpoint implementation in A.

References: [Postgres range exclusions](https://www.postgresql.org/docs/current/rangetypes.html), [Next.js Route Handlers](https://nextjs.org/docs/app/getting-started/route-handlers), [Vercel private Blob security](https://vercel.com/docs/vercel-blob/security).
