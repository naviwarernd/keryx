# Keryx website — product blueprint
v1.0 | 19 December 2026 | Founder review / implementation proposal

## Business decision and source of truth
Keryx is an opportunity-led media business, not a validated underserved-market claim. Prove that location-specific ad campaigns, approachable rates and accountable delivery sell and renew, and that hosts are willing to provide screen and wall access. The website must support that test, not absorb the founder's 8–10 hours/week in software development. Existing [Phase 1 Launch Scope](https://docs.google.com/document/d/1AmuvTzXMiwKPcrEI8iNnpLx8Ta_Rkrgtcm7xgleyq9g/edit) supersedes broader early GTM estimates; [Company Profile](https://docs.google.com/document/d/1QJ-bC-1sUX8l3w1GM8hdSIrGLpyQM3wpdCYXI1jGcOc/edit) and [GTM Plan](https://docs.google.com/document/d/1fNFbyQrKJ_ON-6VxIj_4VZy6NiETMyv_L9KzQEV-Wyw/edit) are strategic reference. [Brand Assets](https://drive.google.com/drive/folders/1C6qkwvbZQbo0qm5J3w5IdvumenZibaBD) contains chosen original Abode Santann-inspired logo and brand kit.

## Product and release architecture
| Release | Outcome | Required capability | Explicitly not included |
|---|---|---|---|
| A0 private preview | Show a polished brand and validate pages with peers | public marketing pages on protected preview, synthetic test leads, admin sign-in, no real contact publication | monetization or live advertising |
| A1 public lead launch | Acquire advertiser + venue partner leads | real enquiry capture, CRM inbox, consent, anti-spam, notifications, verified public listings or honest coming-soon state | instant buying, real payment, client login, portal |
| B live-campaign pilot | Deliver first paid wall and indoor-screen campaigns | approved placements, requests/quotes, hold + approval, payments recorded manually, creative review, evidence / reports, invite-only account, CMS operation | custom digital signage engine, auto-bidding, external ad platforms/PSP, partner self-service |
| C extension (not committed) | Replicate successful network and channel services | partner statement portal, online payments with licensed PSP, screen provider API, optional additional media types, managed online ads | only after separate commercial, legal, technical spec |
| D longer-term (not committed) | Connect scalable media supply and demand | programmatic exchange adapters e.g. AdQuick if actually eligible/onboarded, additional online platforms incl. OpenAI if available, AEO consulting only if validated | no assumed access or revenue |

A0/A1 = Kiro spec keryx-lead-launch. B = keryx-pilot-operations, approval gate. These are software release boundaries within the **business Phase 1** (90-day pilot). Do not confuse website launch with a permitted media site. Target geography: Adenta, Lakeside and Ashaley Botwe survey areas, not promised live coverage. No freestanding structure or outdoor LED.

## Product offers and indicative tests (not public unless approved)
- Wall Local: one approved wall face, exclusive full period, ~4 × 2m budgeting example only; test GHS 1,500/month, three-month preferred, print/installation separately quoted.
- Screen Local: a 10-second still or silent video rotating on one venue screen, one month minimum, GHS 300/month test. 8 sellable + 2 host slots, 100-second loop, planned 10 h/day where practical. Actual orientation, operating hours, dates, specs and price are listing/contract-specific.
- Network/bundle only when actual locations are ready: 3 screens GHS 750/mo; wall + 2 screens GHS 2,000/mo; bundle discounts are illustrative. No advance sale of unconfirmed locations. Use manual quote lines and transparent allocation to venues.
- Price reflects media only; clearly label currency and "indicative, before applicable taxes; production extra" unless verified otherwise. No tax calculation hardcoded; lawyer/accountant approves tax status and invoice wording. No promise of customer sales, footfall, unique impressions or AI reach.

## Actors and journeys
1. Public advertiser: discover product / area -> read specs and indicative availability -> enquiry with business/contact/date/budget -> reference and follow-up expectation. No account required for leads; if no inventory, request desired area instead.
2. Venue/property host: evaluate benefits -> send venue category, area and access/hours details -> founder reviews and visits -> offline contract and approvals -> eligible catalog listing. No automatic site publication or partner revenue promise.
3. Admin/owner: sign in with MFA-protected provider -> prioritize new leads, filter by type/status/date, add notes, assign follow-up, qualify and close -> moderate/publish real media catalog -> export scoped leads (audit). Daily queue and simple dashboard. Staff role future, not necessary for A.
4. Advertiser in B: accept a written quote -> invite verified account -> view campaign state and invoice -> submit creative -> receive approval or requested revision -> verified payment, scheduled then live -> dated wall evidence or validated screen summary -> request renewal. No instant checkout or approval.
5. Operator in B: manage site readiness, capacity, display, operating windows, outages, proof and host settlements manually. Signage CMS is separate, choose after evaluating host hardware; record exact source and real device logs only.
6. Venue host in B: receives reconciled statement manually. No public or private host portal.

## First-live-campaign gate
Website can solicit interest before physical inventory approval, provided privacy and business conditions met. A media site may only be advertised as bookable after documented written rights, applicable municipal/road/safety/insurance and operational approvals, qualified inspection, published actual image/specs and enabled capacity. Unapproved prospective locations remain private; conditional proposals must explicitly say "subject to approvals and site availability" and do not reserve inventory, take unconditional payment or promise activation. Require cleared funds, approved creative and readiness recheck to schedule/activate. If approvals expire, hide listing, freeze new reservations/activation, alert owner, address affected customers. Never bypass operational/legal approvals through UI.

## Success metrics
A: enquiry completion rate = accepted unique valid lead submissions / tracked relevant form sessions (where consent and appropriate analytics enable denominator), number of qualified leads, time to first human reply, host site visits. Set baseline in first 2 weeks; operational target one working-day reply, not guaranteed on marketing site. Record acquisition source with UTM only if supplied and allowed. A success does not require a payment or installed screen. B: at least three distinct paying advertisers in 90 days, approved one-wall and one-screen pilot, measured occupancy, reliability, renewal, cash. Campaign report includes scheduled plays (if known), completed plays, logged downtime and evidence—not unique audience. Occupancy = paid booked slot-days / available sellable slot-days. Host revenue share proposed 20% of collected attributable screen media receipts excluding taxes, refunds and production; confirm signed agreement and quote allocation before statements.

## Roadmap/gates and rough build effort (planning estimate only)
- Sprint 0: founder config, create repo/DB, brand, data privacy; check current stable packages.
- Sprint 1: layout, product/partner pages, honest inventory, forms, database, admin auth. 4–7 focused developer days including QA.
- Sprint 2: admin lead and listing management, notifications, content, accessibility, preview and deployment. 3–6 days; A0 first, A1 privacy/config approval.
- B1 (only after founder approval): commercial workflows, transactional reservation engine, invite-only portal. 5–10 days.
- B2: creative/evidence, verified payments, manual CMS/reporting, retention/security, integration tests. 5–10 days; deploy behind flag then first actual campaign.
These ranges exclude physical signage setup, external account/contract approvals, compliance, UX review cycles, data migration and rework. Kiro speeds scaffolding, not validation. Keep protected staging while awaiting data/privacy approval. Do not claim delivery readiness just because code ships.

## Expansion design constraints
Keep a single media catalog with format-specific data plus typed extension tables as more media types arise. Keep campaign commercial/order lifecycle independent from media delivery adapter. A future provider adapter can have capabilities (availability/quote/schedule/evidence), external references unique per provider/account, webhook signature/idempotency. Do not force native physical inventory and third-party ads into a single slot scheduler. Future channels add separate module/table/API with common campaign/account and reporting projections. Feature flags are server-enforced, not a permission system. Split services only after measured bottlenecks; separate player/worker deployment if needed, never keep a long-running player inside Vercel Functions.
