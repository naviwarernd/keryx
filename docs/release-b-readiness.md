# Release B readiness review (B0)

Date of review: recorded with the Release B foundation work. Source checklist: `docs/06-founder-launch-checklist.md`, section "Before building and operating Release B". Decisions: `docs/adr/0004` to `0006`.

## Status
- Schema and code for Release B are built behind `ENABLE_PILOT_PORTAL=false` and tested with synthetic fixtures only. `src/lib/env.ts` accepts `ENABLE_PILOT_PORTAL=true` outside production only (B2, ADR 0007).
- Building was authorized by the repository owner. That authorization is not evidence that any physical or commercial readiness item is met. All items below are open until the founder supplies evidence.
- B8 (CMS and hardware validation) and B12 (field acceptance and production rollout) cannot be completed by software. They stay open.
- Nothing here is a live client, price, booking or metric. Fixtures are synthetic.

## What software proves versus what only the founder or the field proves
| Checklist item | Software can prove (tests, CI) | Only founder or field can prove | Status |
|---|---|---|---|
| Presales and founder workload (three paying advertisers in 90 days, five committed screen slots before hardware purchase) | Nothing | Signed or paid commitments, workload judgment | Open |
| MMDA classification and permit, road clearance | That a placement cannot be listed or quoted while a required `readiness_record` is missing or expired (Release A gate, reused in B3) | The actual classification, permit, validity dates, not-required rationale | Open |
| Owner authority, signed rights and host agreement | That rights status gates publication and quotes | The signed documents and their terms | Open |
| Structural and electrical inspection, safety | That a SAFETY record gates readiness | The inspection by a qualified person | Open |
| Insurance | That an INSURANCE record with expiry gates readiness | A valid policy | Open |
| Placement dimensions, hours, paid and host slots, dates, quote terms, tax, production charges | That the system stores snapshots and refuses oversell (reservation exclusion, capacity checks) | The approved values themselves | Open |
| Payment verification workflow, cancellation, outage, refund, make-good, host share | That a payment is only VERIFIED by an authorized admin and an invoice is never paid from an upload | Cleared funds in the bank or MoMo account, the policy text, host share | Open |
| Chosen CMS and hardware, offline scheduling, log export | Import validation and dedupe against a fixture file in an assumed format | Which CMS, real device behavior, offline replay, recovery, real log format (B8) | Open, cannot be done by software |
| Advertiser sign-in method | Invitation, verified-email match, revocation and tenant isolation logic | The chosen method and Google or fallback setup | Open |
| Upload types, sizes, scanning and quarantine, retention | State machine (UPLOADING, QUARANTINED, VERIFIED, REJECTED) and authorization | A working scanner and quarantine operation, privacy and retention policy, a real Blob store | Open |
| Signed media rights and sector clearance | That approval requires a rights acknowledgement | The signed rights and any regulated clearance | Open |
| Second Kiro spec review, enabling the portal | Guard stays in place | Owner review and approval | Open |
| Field acceptance with one real placement and one authorized advertiser, real delivery report | Report logic, import validation and dedupe against synthetic data (B9, 0.19.0) | The real campaign, photos, logs, invoice and cleared funds (B12) | Open, cannot be done by software |
| Site economics re-evaluation | Nothing | Real collections, reliability and renewals | Open |

## Not exercisable in the sandbox
- Vercel Blob (no network, no store). See ADR 0005. B6 (ADR 0010) is tested with the in-memory adapter only. **Real Vercel Blob was NOT exercised and no Blob adapter exists.**
- Malware scanning. **No real scanner was exercised**; only the test scanner (EICAR string) and the "not configured" state that blocks release from quarantine.
- Neon, including btree_gist support there. Embedded PostgreSQL 18.7 was verified; Neon was not. See ADR 0005.
- Real Google OAuth flow for advertisers (already untested for staff, ADR 0002).
- Any CMS, device or supplier.

## Conflicts and recommended resolutions
| # | Conflict | Recommendation |
|---|---|---|
| 1 | Spec B0 says do not proceed without proven physical readiness; the owner asked to build B. | Build only behind the flag with synthetic data; keep readiness items open (ADR 0004). |
| 2 | `src/lib/env.ts` rejects `ENABLE_PILOT_PORTAL=true`, but B2 needs a flag-gated portal. | Done in B2: true is allowed outside production only; production stays rejected until B12 and owner approval (ADR 0004, 0007). |
| 3 | docs/03 says test btree_gist "on actual provider before B"; only embedded was testable. | Embedded verified. Run the migration on a Neon preview project before any B deploy; do not weaken the constraint (ADR 0005). |
| 4 | docs/04 requires scanning and quarantine ready before uploads; no scanner is chosen and no new dependency is allowed. | Owner decision. Uploads stay disabled in B6 until a scanner process exists; code treats unverified assets as non-downloadable. |
| 5 | docs/03 says a conditional quote never holds or books, and "quote accepted with no inventory is not confirmed". | Done in B4 (0.15.0): the service refuses hold and confirm for conditional quotes, the database refuses a booking from one (0003), and the UI shows the approval wording (ADR 0008). |
| 6 | docs/03 names a lead link "on qualification" but `lead` has no organization FK. | Link on the B side first; add `lead.organization_id` only if the owner wants it (ADR 0006). |
| 7 | `placement.capacity` is an integer; B needs per-unit rows. | Done in B3 (0.14.0): staff add units from explicit approved counts at `/admin/inventory`; no automatic backfill, no default counts (ADR 0006). The 8 paid, 2 host and 100 second loop figures are shown only as labelled illustration. Real approved counts remain a founder input. |
| 8 | docs/03 `delivery_event` and `creative_version` uniqueness wording is ambiguous (scope, nullable column). | B1 chooses and documents the indexes in the migration (ADR 0006). |
| 9 | docs/04 shows 8 paid and 2 host slots and a 100s loop as illustrative, not approved. | Treat as examples. Never seed them as real inventory. Capacity comes from the owner-approved placement only. |
| 10 | docs/04 lists Blob env vars (`BLOB_*`) that A parses as optional. | Keep optional until B6; require them only when portal uploads are enabled. |
| 11 | Better Auth rate limiting is in memory, per instance (docs/04). Invitation acceptance adds an authenticated endpoint. | Add rate limiting on invitation consumption in B2 (the existing per-staff admin limiter is staff only). |
| 12 | docs/03 says a hold is "proposed 48h, configure by quote" and the spec lists no quote price. | Done in B4: `hold_duration_hours` defaults to 48 and the founder can set it per quote. Every price and tax amount is typed by the founder per quote; there are no default rates (ADR 0008). |
| 13 | A DECLINED, EXPIRED or WITHDRAWN quote could be set to ACCEPTED by a raw writer (open B1 review gap). | Done in B4: migration 0005 trigger `quote_state_machine` enforces the state machine, with tests on PostgreSQL 17 and 18. |
| 14 | docs/03 expects booking, invoice and payment admin but names no refund record, creative gate source or report gate source before B6 and B9. | Done in B5 (0.16.0): `payment_adjustment` for refunds and credits, audited manual creative record and report exception ports that block by default, database state machines for payments and bookings, incident blocking (ADR 0009, migrations 0006 and 0007). |

## Owner decisions still needed
Invitation token delivery (B2 is manual: staff copy the one-time link and send it themselves; no email carries tokens, and the owner must decide whether to add a delivery channel), unverified live Google sign-in for advertisers (only seeded test sessions have been exercised), lead-to-organization link and organization suspend (not built in B2), placement and permits, rights agreement, inspections, insurance, quote terms, written acceptance wording (terms version) and tax labels, payment workflow, CMS and hardware, advertiser sign-in method, upload scanning and retention, host share, whether to add `lead.organization_id`, Neon btree_gist confirmation, and approval to lift the production guard.

## B10 host statements and renewal quotes (0.20.0)
Built and tested with synthetic fixtures (ADR 0013). **No host share is approved by software:** there is no default, and the founder must enter the share from a signed agreement. Tax and production exclusion relies on the amounts the founder entered on the quote, which are never recomputed. Statements are prepared manually and nothing is transferred. **Still open:** validation of a real signed agreement, real tax figures and real receipts by the founder or an accountant. Wall owner arrangements are out of scope. **Agreement changes must align to month boundaries:** one agreement version has to cover the whole statement month (`effective_to` is exclusive), so a change on the 15th blocks that month with AGREEMENT_NOT_EFFECTIVE. Set the new version to start on the 1st. A correction revision of a paid month is paid net of what was already paid.

## B9 delivery evidence, import and reports (0.19.0)
Built and tested with synthetic fixtures and the test storage adapter (ADR 0012). **Not met:** the B9 item "actual sample with authorized data". No real vendor export exists, so import validation has only run against `tests/fixtures/synthetic-screen-log.csv`. Deferred to B8 and B12. **B8 is NOT complete:** the documents were produced under `docs/pilot/` (vendor capability sheet, device and playlist mapping, offline recovery test procedure, manual operating procedure, field acceptance checklist), all with fields marked FOUNDER TO COMPLETE. Only the founder and the field can choose the CMS, supply real hardware, run the offline tests and provide a real log. B12 is not complete. The B5 manual report exception stays available because real logs may not exist.

## B7 portal pages (0.18.0)
Built and tested with test sessions and the in-memory storage adapter (ADR 0011). **Not verified:** live Google sign-in for advertisers, real Vercel Blob upload and adapter, real malware scanning. Migration 0010 adds `lead.source` and `lead.source_booking_id` for renewal leads. Founder decisions still open: renewal wording and whether staff should see the renewal source in the lead inbox beyond the stored field, plus the B6 items below.

## Founder steps for B6 (creative storage)
1. Create a private Vercel Blob store and set `BLOB_STORE_ID`, `BLOB_READ_WRITE_TOKEN` and `BLOB_WEBHOOK_PUBLIC_KEY` in the host environment only. Never commit them.
2. Ask for the Vercel Blob adapter to be written and verified against the installed `@vercel/blob` typings (private store, client upload token). Until then `CREATIVE_STORAGE_MODE=vercel-blob` answers 503 `STORAGE_DISABLED`; keep the mode `off` in production. **Setting `vercel-blob` before the adapter exists blocks scheduling for every booking:** uploads answer 503 and the B5 gate refuses manual records. Any other unrecognised value also fails closed the same way.
3. Decide the malware scanner (vendor or service) and approve integrating it behind the `MalwareScanner` port. Until then every upload stays QUARANTINED and only an audited admin override releases it.
4. Approve or change the quarantine and failed-upload retention (proposal: 14 days, `CREATIVE_QUARANTINE_RETENTION_DAYS`) and decide how to handle quarantined assets that already have a version (never purged today, accepted follow-up in ADR 0010).
5. Decide the creative expiry policy (`creative_version.expires_at` is not set by code) and the rights and regulated-sector clearance wording.
6. Decide whether MP4 stays an offline vendor process (it is refused in software).
