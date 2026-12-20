# ADR 0004: Release B readiness gate and flag-scoped build

Status: accepted for scope (B0), owner decisions listed below remain open

## Context
`.kiro/specs/keryx-pilot-operations/tasks.md` B0 says: do not proceed if physical readiness cannot be proven. Nothing in the repository can prove physical readiness. The "Before building and operating Release B" section of `docs/06-founder-launch-checklist.md` is entirely unchecked, and no supplier contract, permit, payment or deployment exists (docs/06, decision log note).

## Decision
The repository owner asked for Release B to be built. That is recorded here as an owner-approved scope limit, not as evidence of readiness:

- Release B schema and code (B1 onward) are built behind `ENABLE_PILOT_PORTAL=false` and exercised only with synthetic fixtures. Synthetic data is never described as live, real or contracted.
- B0 is not marked complete in `tasks.md` as a readiness proof. The review itself is delivered (this ADR set and `docs/release-b-readiness.md`), but the readiness items stay open.
- B8 (CMS and hardware validation) and B12 (field acceptance and production rollout) cannot be completed by software. They need a chosen CMS, real hardware, an approved placement and an authorized advertiser. They stay open until the founder supplies that evidence.
- No clients, prices, quotes, metrics or delivery figures are invented. Fixtures use obviously synthetic names and amounts.
- No payment provider, no custom player and no CMS API integration are built by default (spec B5, B8).

## Relaxing the `ENABLE_PILOT_PORTAL` guard (not done now)
`src/lib/env.ts` line 55 currently fails parsing when `ENABLE_PILOT_PORTAL` is true ("must be false in Release A"). This stays unchanged in B0 and B1, because B1 adds no portal route or code that reads the flag.

Recommendation for the later task that first adds a flag-gated portal route (B2):
1. Allow `true` only when `APP_ENV` is `development`, `test` or `preview`, so portal code can be tested. Keep rejecting it when `APP_ENV=production`.
2. Keep production rejection until B12 acceptance evidence exists and the owner approves. Lifting it is a separate, reviewed change with its own ADR, not a side effect of a feature task.
3. When true, require the storage variables (`BLOB_*`) only in the task that adds uploads (B6), not before.
4. Every portal route and service must check the flag server side and return 404 when it is off, in addition to the env guard.
5. Update `.env.example` and `src/lib/env-example.test.ts` in the same change and add env tests for each environment.

## Open owner decisions
These come from the docs/06 checklist and the spec. The code cannot decide them.
- Presales and founder workload validation (docs/06 first item).
- Chosen pilot placement, MMDA classification and permits, signed rights and host agreement, inspections, insurance, road clearance.
- Placement dimensions, hours, paid and host slot counts, quote terms, tax, production charges, payment verification workflow, cancellation, outage, refund and make-good policy, host share.
- Chosen CMS and hardware.
- Advertiser sign-in method, upload types and sizes, scanning and quarantine, retention, media rights and sector clearance.
