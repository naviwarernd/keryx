# Design — Release A

## System map
```mermaid
flowchart LR
  U[Advertiser / host] --> W[Public Next.js pages]
  W --> API[Route Handlers + Zod]
  A[Owner] --> Auth[Better Auth + verified Google]
  Auth --> Admin[Private admin]
  Admin --> S[Domain services / staff policy]
  API --> S
  S --> DB[(Neon Postgres)]
  DB --> O[Durable outbox]
  O --> N[Resend adapter]
  Admin --> O
```
One Next.js App Router deployable, Node runtime. Public mostly server-rendered; client only form, nav and necessary interactions. Private route no shared caching. Server route handlers validate input and delegate to service methods. Services own transaction/auth; repository uses Drizzle; seed scripts for synthetic preview only. Better Auth route /api/auth/[...all] with DB session tables as library-managed. Google verified identity is mapped to a staff row by owner bootstrap; nobody receives ADMIN just from sign-in. Use server-side current staff lookup per request, versioned status transitions and database session revocation on removal. Read docs/03-data-and-api.md for canonical schema/endpoint definitions.

## Lead submission sequence
```mermaid
sequenceDiagram
  participant B as Browser
  participant R as API
  participant P as Postgres
  participant E as Email provider
  B->>R: POST /api/v1/leads + key + captcha proof
  R->>R: origin checks, gate, Zod, rate limit
  R->>P: lookup successful idempotency key and payload digest
  alt first request
    R->>R: verify fresh Turnstile token
    R->>P: transaction (lead, audit, idempotency, outbox)
    P-->>R: COMMIT
  else same payload replay
    P-->>R: stored response
  end
  R-->>B: lead reference (no booking)
  R->>E: optional bounded attempt after commit
  Note over P,E: retry via admin/secured cron, outbox lease + dedup
```
Step order: rate-limit before expensive calls; existing success replay after basic origin/field/gate validation; payload digest omits volatile captcha; server-generated reference random distinct from ID. On concurrent first attempts unique DB key wins; handle conflict from transaction by re-reading digest and response (other request may receive retry if pending). Same key different payload 409. Turnstile server failure -> fail closed, show retry. Form success only after commit. Email provider failure never changes committed lead; asynchronous outbox persisted before response, bounded attempted send via framework-supported post-response or simply poll/retry; no fire-and-forget guarantee. Implement first real send as bounded synchronous after commit or cron/manual retry; hide email delivery from lead confirmation.

## Site/catalog design
In A store site and one/multiple placement records with actual specs/readiness fields. Use static format pages independent of catalog. Server query ensures published + actual required approval checklist valid-through + active/readiness and no sensitive properties. Preserve site draft metadata privately. No reservation calendar yet. Public media photo path under approved public store or repo only after owner documented rights; A supports owner-supplied approved assets via curated public asset references (no anonymous upload). Publication uses transactional check plus audit; include readiness and pause switch. Expiry check on every query / no stale cache leaking expired approvals; manual unpublish invalidates route/sitemap. Lead deep link validates public placement or desired area.

## Admin design
- /admin server layout checks role (UX gate), services recheck in every read/mutation. Admin nav/pages described in UX doc. Use row version or updatedAt expected value in PATCH; state transitions not generic JSON writes.
- Lead state: NEW→CONTACTED→QUALIFIED→WON/LOST; NEW/CONTACTED/QUALIFIED can become INVALID/DUPLICATE (reason); owner may reopen LOST/INVALID/DUPLICATE with reason -> NEW. WON denotes qualified outcome converted manually in A, not a system booking. Notes append-only. Keep source and consent fields immutable. No automated cold outreach.
- Notifications outbox unique(event_key), attempt count, next_at, lease/claim and state. On provider error retry exponential within max and show dead-letter with human action; never hold DB transaction while network request. Protect cron GET route with bearer secret and use finite batch; first MVP admin retry enough.
- Privacy/deletion workflow manual verified request; no broad self-service deletion endpoint; lawful retention and audit no PII in audit JSON. Analytics disabled pending owner approval.

## UI + release
See docs/02. Use real horizontal logo or dark alternative, accessible components, semantic markup, mobile. Index only canonical public marketing/verified listing routes in production; protected preview auth/noindex. All envs separate DB, email adapter and test credentials; use safe default flags. See docs/04,05 for security, deployment and test contracts. 
