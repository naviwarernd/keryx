# Design — Release B (deferred)
Use the same Next.js monolith, database, auth, brand and domain boundaries. Add modules only now. Design remains intentionally CMS-agnostic until actual host screen and CMS are selected.

```mermaid
flowchart LR
  A[Admin] --> Q[Quote / reservation / booking]
  Q --> DB[(Postgres)]
  P[Invite-only advertiser] --> I[Membership policy]
  I --> Q
  P --> U[Private upload service]
  U --> B[(Private Blob)]
  A --> R[Creative review / billing]
  R --> DB
  R --> Q
  A --> D[CMS log import / wall evidence]
  D --> F[Delivery report]
  F --> DB
  F --> P
  S[Existing signage CMS and venue device] --> D
  A --> S
```
CMS sits outside Vercel; the operator publishes approved creative to chosen CMS manually, verifies scheduled hours and playlist, records actual activation. Device must cache approved content locally and recover after loss, prove actual playback, unique device ID/credentials, no surveillance. Select provider with contractual data export/health and supported hardware, offline retention and control; not a fabricated integration. No remote control or video proxy in app. B supports manual CSV import after dry run, adapter interface later. Proof records actual source and completeness. See docs/04.

## Key flows
1. Qualify lead → explicitly create/link advertiser org → invite verified email → written quote including terms/price snapshot.
2. Conditional quote if site not eligible; no active reservation. Approved eligible quote → transactionally lock/create hold for unit/date, send quote expiry → written acceptance documented → confirm in atomic transaction. If conflict, rollback and ask admin to select dates/units. Hold expiration job opportunistic + optional scheduled; no NOW in partial constraint.
3. After confirmation → invoice record, reported bank/MoMo reference → ADMIN verifies funds externally (manual only) → account can see status. Upload creative with scoped token: private store, create UPLOADING asset, authorized direct upload, callback verified/deduped, size/magic check and quarantine, review. Do not send file bytes in Vercel Function request beyond limits. In first B allow JPEG/PNG and approved MP4 with reliable inspection/scanning; if MP4 validation not ready keep MP4 submission offline/controlled vendor process and report limitation, do not allow arbitrary public downloads. Portal assets private.
4. When all gates met, admin records agreed schedule and chosen CMS playlist/version and verification → SCHEDULED. After actual posting/play confirmed → LIVE. Store planned windows and actual start separately. Outage/revocation → incident + flag; offline device cache must not continue revoked/expired assets beyond known authorization TTL; operator safe fallback on uncertainty and manual urgent onsite removal if disconnected.
5. At report period end → import validated event rows or dated photos, source/coverage; build draft summary and admin review → publish version; only own org can read (active membership). Mark completed when end date and evidence/exception resolution. Host monthly statement calculates verified collected allocated media, not invoice total; paid recorded manually. 
   
## Data / concurrency details
See docs/03 for schema and SQL exclusion. Use interactive transactions via transaction-capable Postgres driver. Verify sorting/locking all unit rows and atomic conversion, expiry under lock, proper cancellation. Test on actual Postgres: two simultaneous requests for same wall → exactly one active reservation; screen 8 sellable units → max 8 for identical days, host excluded; two disjoint dates allowed; multi-line conflict rolls back; retry identical accepted quote no duplicate. If current database provider disallows btree_gist, stop B booking launch until equivalent serializable lock model implemented and proven; do not silently rely on client calendars.

## Web UX
Private portal route grouped under auth. On all page fetches and APIs, use org membership from server, filter SQL by org. UI status derives from independent booking/payment/review readiness; no optimistic "Live" before operational confirmation. Quote/invoice snapshots preserve currency and explicit price breakdown. Portal uses same brand and components, not a marketing dashboard. No self-service payment button until separate PSP spec. Admin operations tab includes approvals expiring, holds due, pending creative review, payments await verify, upcoming scheduled, incidents, report pending and renewal. Show no aggregate metrics if unavailable; labels "No log data" not "0 viewers."

## Integrations and future
Provider ports can be introduced where dependency exists: EmailProvider (A), PrivateMediaStore (B), DeliveryEvidenceImporter (B), later ScreenCMSProvider with optional syncSchedule/fetchHealth/fetchPlayback (not implement ahead of chosen CMS). New channel types use discrete capability-specific engine and external IDs. Existing native wall/screen capacity correctness unchanged. 
