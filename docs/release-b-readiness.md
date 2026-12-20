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
| Field acceptance with one real placement and one authorized advertiser, real delivery report | Report logic against synthetic data | The real campaign, photos, logs, invoice and cleared funds (B12) | Open, cannot be done by software |
| Site economics re-evaluation | Nothing | Real collections, reliability and renewals | Open |

## Not exercisable in the sandbox
- Vercel Blob (no network, no store). See ADR 0005.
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
| 5 | docs/03 says a conditional quote never holds or books, and "quote accepted with no inventory is not confirmed". | Enforce in B4 with tests; B1 uses CHECK constraints where possible (`conditional` quotes have no hold owner). |
| 6 | docs/03 names a lead link "on qualification" but `lead` has no organization FK. | Link on the B side first; add `lead.organization_id` only if the owner wants it (ADR 0006). |
| 7 | `placement.capacity` is an integer; B needs per-unit rows. | Done in B3 (0.14.0): staff add units from explicit approved counts at `/admin/inventory`; no automatic backfill, no default counts (ADR 0006). The 8 paid, 2 host and 100 second loop figures are shown only as labelled illustration. Real approved counts remain a founder input. |
| 8 | docs/03 `delivery_event` and `creative_version` uniqueness wording is ambiguous (scope, nullable column). | B1 chooses and documents the indexes in the migration (ADR 0006). |
| 9 | docs/04 shows 8 paid and 2 host slots and a 100s loop as illustrative, not approved. | Treat as examples. Never seed them as real inventory. Capacity comes from the owner-approved placement only. |
| 10 | docs/04 lists Blob env vars (`BLOB_*`) that A parses as optional. | Keep optional until B6; require them only when portal uploads are enabled. |
| 11 | Better Auth rate limiting is in memory, per instance (docs/04). Invitation acceptance adds an authenticated endpoint. | Add rate limiting on invitation consumption in B2 (the existing per-staff admin limiter is staff only). |

## Owner decisions still needed
Invitation token delivery (B2 is manual: staff copy the one-time link and send it themselves; no email carries tokens, and the owner must decide whether to add a delivery channel), unverified live Google sign-in for advertisers (only seeded test sessions have been exercised), lead-to-organization link and organization suspend (not built in B2), placement and permits, rights agreement, inspections, insurance, quote terms and tax, payment workflow, CMS and hardware, advertiser sign-in method, upload scanning and retention, host share, whether to add `lead.organization_id`, Neon btree_gist confirmation, and approval to lift the production guard.
