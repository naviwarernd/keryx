# Requirements — Release A: lead generation and private admin

## Goal
Secure qualified advertiser and property/venue enquiries without claiming non-existent inventory. This is a working website and lean CRM, not mockup or marketplace. A0 protected/synthetic preview; A1 live only after founder signs off privacy and contact details. Requirements use IDs; MUST = release requirement. See docs/01–06 for normative details.

## A1 Marketing and brand
**Story** As a potential advertiser, I want to understand the two launch products and trust Keryx before providing my contact details.
1. WHEN accessing the public home, THEN show original Keryx logo, honest launch message, Wall and Screens, process, partners CTA, FAQ, clear quote CTA (no live claim before verified).
2. WHEN navigating public pages, THEN allow /advertise, format pages, /locations, /partners, /about, /contact, /request-quote, legal and optional useful resources, with responsive nav and accessible UI.
3. WHEN viewport is 320–1440px, THEN retain readable typography, no horizontal overflow, touch/keyboard-accessible form controls and meaningful headings.
4. WHEN no approved content/photos/locations exist, THEN show truthful empty/pre-launch states and the format/area enquiry path; do not fabricate testimonials, photos or inventory. No public price unless founder marks it publishable.
5. WHEN preview is not production, THEN enforce noindex and provider access controls, no real submissions or live sends; never expose production PII.

## A2 Public catalog
**Story** As a buyer, I want to discover actual approved locations.
1. WHEN admin has published a valid signed-rights + approvals + operational-readiness location with authorized media, THEN expose its public DTO, formats, area, actual specs/availability request and optional approved indicative price.
2. WHEN a site is not published, no longer ready, approval expired or flagged unavailable, THEN exclude unpublished/ineligible sites from public queries and index; public detail returns 404 (temporarily unavailable status only for still-approved paused units where founder explicitly allows a detail page; no booking request).
3. WHEN filtering by valid format or area, THEN list only eligible public records; if none, show an enquiry CTA.
4. WHEN quote form preselects location, THEN validate current eligibility again on submit; stale location returns a clear actionable validation error allowing area enquiry instead.
5. WHEN an admin publishes, THEN verify readiness fields/approval check, audit transition and revalidate cache; a listing is not a committed booking.

## A3 Lead intake
**Story** As an advertiser or host, I can request help without an account.
1. WHEN live intake enabled and valid request, privacy ack and anti-spam/limits pass, THEN persist one lead and outbox event in one DB transaction, return stable safe reference, log no PII, show receipt message.
2. WHEN client retries after timeout using same idempotency key and same payload, THEN return original response without duplicate; changed payload with same key returns 409. Validate Turnstile for first attempt only, require fresh token for new attempt.
3. WHEN required contact absent, malformed dates/format/budget/description, privacy ack missing or stale location, THEN return field errors 422; do not store lead. Prevent honeypot/bot/malformed content and cap JSON size and rate-limit; do not return token internals.
4. WHEN intake disabled by config or dependencies unavailable, THEN show maintenance/disabled copy and meaningful alternative verified contact (if available); no success or marketing subscription; API returns 503.
5. WHEN marketer opt-in unchecked, THEN do not enrol in marketing; store acknowledgement version/time and separate optional opted-in timestamp. No external marketing integration in A.
6. WHEN submitted valid provider email/phone, THEN record source and requested type; no public file upload and no card/ID fields.

## A4 Identity and admin
**Story** As founder, I can manage leads/locations privately and efficiently.
1. WHEN signing in using verified Google identity, THEN only active staff row grants role; other authenticated users have no staff privileges; admin bootstrap explicit owner CLI.
2. WHEN accessing /admin pages or admin endpoints, THEN require server-side session and staff role; no unauthorized disclosure through nested routes/direct object IDs. Staff account removal takes effect at next request.
3. WHEN owner searches/filter/paginates leads, THEN see actual data; set state, next action, assignment/self and notes in audited transaction; valid transitions enforced; no destructive action without policy.
4. WHEN exporting selected leads, THEN require ADMIN, audit export, limit scope/count and escape formula injection; no arbitrary bulk export by other roles.
5. WHEN editing site drafts, THEN manage readiness details, format-specific attributes, photos, publication and rate. Unready cannot publish. Settings owner-only.
6. WHEN command is attempted by unauthorized or stale concurrency version, THEN fail 403 or 409, no side effect.

## A5 Notifications and reliability
1. WHEN database lead write commits, THEN enqueue email notification to configured owner; optional acknowledged transactional email for requester with email (no sensitive brief in email). Provider failure leaves lead stored and retry visible, duplicate sends mitigated with unique outbox/event key and provider idempotency where supported.
2. WHEN owner reviews inbox, THEN notification failures/pending retry are visible; manual retry and bounded authenticated cron if configured. Never return success before lead durable, but email failure does not reverse lead submission.
3. WHEN request is invalid or service dependency down, THEN provide safe actionable error and log request ID (no contacts, auth headers, body, secrets). Rate limit and provider outages tested.
4. WHEN public content served, THEN metadata/canonical/sitemap/robots are accurate; protected data excluded and actually authenticated. Set aggregate analytics only after owner approves privacy.
5. WHEN release assessed, THEN tests in docs/05 pass, owner readiness/privacy gate signed, separate preview database, secure headers and deploy rollback; no hidden placeholder actions. Accessible confirmation/errors and mobile UI. See requirements A1–A5 test matrix.

## Out of scope A
Account portal, quote/booking transactions, online payments, real campaign upload, delivery engine, settlements and screen control; B spec. No managed online media or external marketplace integration. Public prospect leads can be captured once compliance ready, not booked inventory. 
