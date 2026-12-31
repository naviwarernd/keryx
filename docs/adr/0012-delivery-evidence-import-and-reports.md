# ADR 0012: Delivery evidence, screen log import and reports (B9)

Status: accepted for B9 (0.19.0). Behind `ENABLE_PILOT_PORTAL`. Tested with synthetic fixtures and the test storage adapter only. **No authorized real log sample exists. That B9 acceptance item is not met and is deferred to B8 and B12.** No CMS, hardware or vendor is chosen, and no CMS integration exists.

## Schema (migration 0011, additive)
- `ingestion_batch`: one row per applied import. `batch_key` is the preview token (sha256 of file bytes, mapping, declared coverage and the active device and creative mapping state), unique. Stores source system, file sha256, row counts, the mapping object (for audit), declared coverage start and end, and known gaps. Append-only (trigger). File bytes and raw rows are never stored or logged.
- `delivery_coverage`: per booking line and device, written at apply from the coverage the admin declared (clipped to the line). Append-only. Coverage is never inferred from events.
- `delivery_device_map` (source device reference to placement) and `delivery_creative_map` (vendor creative id to creative version): free text identifiers, one ACTIVE mapping per id (partial unique index), deactivate only, never edited.
- `evidence.rejection_reason` and `evidence.rights_ack_at`, with a check that REJECTED needs a reason.
- `delivery_event.ingestion_batch_id` stays text from B1 and holds the batch uuid as text. No foreign key was added.

## Status reuse
The B1 enums are kept, so no CHECK changed. Evidence uses PENDING, APPROVED, REJECTED (labels Pending review, Accepted, Rejected). Reports use DRAFT and PUBLISHED. APPROVED is unused for reports: publish sets the approved and published columns together. A trigger that froze DRAFT snapshots was tried and removed because a B1 test defines that drafts may change. The service never edits a draft. Published rows are immutable through the B1 trigger `report_published_immutable`. A correction is a new revision (max + 1 per booking and period, under the booking row lock).

## Import model
- `POST /api/v1/admin/delivery/import`, ADMIN only. Body: mode (`dry_run` or `apply`), format (CSV or JSON), content, mapping, declared coverage, previewToken. Limits: 2 MiB, 10,000 rows, 60 columns, 500 characters per field, 50 gaps. The route body limit is 2 MiB + 64 KiB (413 above). Rate limit 10 per minute per staff.
- The mapping is CMS-agnostic: column names, time format and time zone, outcome vocabulary. It is chosen per import and stored with the batch.
- Dry run writes nothing and returns counts and reject codes. Apply requires a preview token equal to the recomputed one, takes `pg_advisory_xact_lock` on the file, mapping and coverage hash, and replays the stored batch when one with the same token exists (`replayed: true`). The token includes a hash of the active device and creative mappings, so fixing a mapping and re-running the same file gives a new token and a new batch (rows already imported count as duplicates); a token from before the fix is refused. The token is recomputable by anyone holding the input, so it checks that apply sees what the dry run saw. It does not prove a dry run happened; the ADMIN session is the authority.
- Events are inserted with `ON CONFLICT DO NOTHING` on (source_system, device_ref, external_event_id). Overlapping files and concurrent applies never double count. The batch row is inserted after the events so counts are exact.
- Reason codes: MALFORMED, NON_COMPLETED_OUTCOME, CLOCK_SKEW (start or completion more than 5 minutes in the future, or completion before start), UNKNOWN_DEVICE, UNKNOWN_CAMPAIGN_OR_CREATIVE (also: creative not approved yet at play time, or not on the device's placement), OUT_OF_WINDOW (also outside declared coverage, inside a declared gap, or booking not LIVE or COMPLETED), DUPLICATE (stored, or earlier in the file). Declared coverage may not end in the future. Rows are never fabricated and gaps are never filled.
- Matching: device reference to placement through the map; vendor creative id to an APPROVED or decided SUPERSEDED creative version; then the booking line on that placement. The contract window is the booking line dates (Accra, end exclusive).

## Metrics and statuses
`src/modules/delivery/metrics.ts` is pure. Each metric has a `status` (KNOWN, PARTIAL, UNAVAILABLE), a value and a `basis` sentence. The percentages in basis text show up to two decimals so a small ratio is not rounded to 0%.
- Scheduled plays: sum over entered operating windows of floor(window seconds / actual loop seconds). Operating windows are structured per report (start date, end date exclusive, HH:MM start and end) because B5 stores them as free text. Unknown loop seconds or no windows give UNAVAILABLE.
- Completed plays: unique validated events. No coverage gives UNAVAILABLE ("Delivery count unavailable"), never 0. Full coverage with no events is KNOWN 0. Partial coverage is a lower bound (PARTIAL) with no delivery rate.
- Coverage ratio: declared coverage over operating time, averaged over the expected devices (active mapped devices of the placement). With no windows only calendar coverage is judged.
- Downtime: documented incident intervals only. An incident without an interval is disclosed as not counted.
- Uptime: (covered operating seconds minus documented downtime) divided by contracted seconds, never KNOWN: no source states that a screen was on, so it is at most PARTIAL, declared log coverage seconds minus documented incident time (counted once, inside coverage). Coverage is not evidence the screen was on, and the basis text says so; the figure is shown only when the logs hold at least one completed play. The portal counts distinct imported files and distinct gap intervals, so a re-import after a mapping fix is not shown as a second import. With no completed plays in the logs it is UNAVAILABLE. Zero recorded incidents gives downtime PARTIAL "none recorded", not documented zero. Incidents are recorded per placement, so they include any recorded during other bookings of the placement. Never derived from missing events.
- Delivery rate: only when scheduled and completed are comparable and coverage is full.
- A vendor aggregate is shown as such, labelled with method and coverage. The type has no audience, impression, viewer or sales metric. Wall reports list posting, inspection and removal dates, days covered and incidents.
- The docs illustration (10 h x 30 d / 100 s = 10,800; 95% gives 10,260) is reproduced only as a unit test of the formula with its stated assumptions.

## Wall evidence
Two-step upload because the `PrivateMediaStore` port has no server-side put: staff request an upload token (asset category EVIDENCE, organization null, so no portal path can read it), upload directly, then record the evidence. The B6 pipeline runs (declared type and size, magic bytes, dimensions, sha256, scan). Only VERIFIED files are accepted and there is no scan override for evidence. The location method is a controlled list. Evidence is allowed on wall placements for SCHEDULED, LIVE or COMPLETED bookings. APPROVED and REJECTED records are final and never deleted. Staff download is `GET /api/v1/admin/evidence/:id/download`.

## Reports and portal
- `POST /api/v1/admin/bookings/:id/reports` (LIVE or COMPLETED, period inside the contract dates) creates a DRAFT. `POST /api/v1/admin/reports/:id/publish` (expectedVersion) publishes and bumps the booking version because the B5 gate changes.
The B5 gate reads the stored snapshot defensively (`snapshotStatesFigure`): a malformed or unknown snapshot counts as stating no figure, so the gate stays closed and never throws.
- `GET /api/v1/portal/bookings/:id/reports` returns only own-organization PUBLISHED reports through an explicit allowlist (`PORTAL_REPORT_KEYS`), flags the newest revision per period and shows an honest empty state. `sourceCoverage` is projected to import count, gap intervals and device counts; vendor system names and import file hashes stay internal. A foreign booking answers 404.
- Download `.../reports/:reportId/download?format=html|csv` is generated, escaped, formula-safe for CSV, `attachment`, `private, no-store`, `nosniff`, with a `default-src 'none'` CSP. There is no PDF dependency.

## B5 report port replaced
`REPORT_MODULE_AVAILABLE` is true. `reportEvidenceForBooking` passes with a PUBLISHED report whose period spans the whole contract (start to end) and that states at least one figure (completed plays or coverage for a screen, days covered for a wall) (source MODULE), or with the audited manual exception (source EXCEPTION, reason required). The exception stays on purpose because real CMS logs may not exist. Otherwise LIVE to COMPLETED is blocked. The B5 tests were not weakened.

## Not verified
Real CMS exports and device behavior, an authorized real log sample, real Vercel Blob (no adapter), real malware scanning. The B8 documents under `docs/pilot/` are templates for the founder.
