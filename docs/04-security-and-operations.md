# Security, privacy, operations and media delivery

## Security and data protection are launch gates
The Ghana Data Protection Commission states registration is required before processing personal data and organisations should publish a privacy policy and implement safeguards. See [DPC registration](https://dpc.gov.gh/services/register-as-a-data-controller-or-processor/), [organisational obligations](https://dpc.gov.gh/about/for-organisations/), [registration portal](https://app.dpc.gov.gh/). Founder must confirm applicable registration, legal role, tier, data protection supervisor, lawful bases, processor agreements/cross-border transfers and actual privacy wording before collecting real data. This document is an engineering checklist, not legal advice or legal clearance. Existing Phase 1 scope also requires ORC/GRA/BOP and site-specific written approvals; verify them offline. Private preview uses synthetic leads only until approved. Public marketing with real data capture disabled remains no-contact until compliance is decided (ensure other tracking/personal data processing reviewed too).

### Privacy controls
- Data map: public applicant gives minimal business/contact, preferred area/budget/brief, consent/version and UTM only if appropriate. Host intake no deed/ID attachments. Keep operational site agreements/private permits and payment refs private; no personal data from employer, no sensitive demographics or unnecessary identity numbers.
- Publish accurate privacy notice: actual legal/controller identity and contact, data categories, purpose/lawful basis, processor recipients (hosting, DB, identity, email, optional captcha/analytics/media), cross-border handling, retention, lawful rights and request channel, DPC contact/complaint details as applicable. State contact enquiry processing distinct from optional marketing; checkbox acknowledgement is not blanket consent to everything. Store version/time, marketing opt-in separate unchecked. Founder approves any direct outreach/analytics/cookies. No newsletter integration at launch.
- Proposed retention to validate: unqualified/inactive leads 12 months from last contact; spam/limit keys 7 days or less (rate windows 24–48h); login/session by configured expiry; failed uploads/quarantine 7–30 days; operational raw screen logs 90 days then aggregate after review; customer contracts/financial records retain as required by applicable law/tax/contract and approved policy (do not guess statutory duration). Owner decides retention/hold, documented exceptions. Provide restricted admin/manual data access/correction/deletion workflow, verified identity, delete/anonymize where permitted; retain only necessary audit/accounting record. No public deletion or export endpoints. Enforce cleanup via owner job and record counts not PII.
- No face recognition, phone-device tracking, camera analytics, location stalking, or surveillance of venue visitors. Images should avoid identifiable passersby; blur/obtain appropriate rights before publishing. No audience analytics inferred from screen logs.
- Encrypt in transit HTTPS and managed at rest; least privilege users, no client-side DB URL, private store. Review processor country/region/contract, access list and support contacts before production. Do not promise in-country data residency unless verified. Plan response to incidents: contain (disable intake/revoke tokens), assess scope, preserve necessary logs, seek legal/DPC guidance on notification, document remediation and contact affected parties when required. 
   
## Threat model and mitigations
| Threat | Controls | Acceptance evidence |
|---|---|---|
| Bot/spam, form flood, replay | CAPTCHA server verification, honeypot, JSON ≤16 KB (choose exact tested max), HMAC keyed rate windows per source/contact hash, 5 requests/15 min and 20/day per source as initial configurable limits, global budget alerts, idempotency | malicious payload, rate limit, repeated successful request tests |
| Privilege escalation / IDOR | Better Auth verified Google, user != staff, owner bootstrap only, MFA at identity provider for admins, active staff/org checks per service, SQL ownership scope, foreign ID 404, revocation | anon/ordinary/foreign/revoked direct API tests |
| CSRF/session theft | HTTPS, secure HttpOnly SameSite cookies per auth config; Better Auth origin protection; app mutations validate configured trusted origins (not Host supplied by client), CSRF protection appropriate to framework, same-origin APIs, no wildcard CORS | cross-origin mutation blocked; login callback tests |
| XSS/injection | React escaping, no dangerouslySetInnerHTML for user fields, sanitized curated Markdown, parameterized Drizzle/SQL, CSP scoped to required domains/nonce as appropriate, validate URLs/media types, output encoding, CSV prefix formula strings | malicious lead/URL/code formula tests |
| Secret leak | server-only config and DB, never NEXT_PUBLIC except public values, .env ignored, secret scanning, separate env credentials, no raw request logs, no API key in browser; rotate compromised keys | audit bundle/logs, Git diff, build env test |
| Abusive files (B) | scoped upload token, known organization/resource/path, size and magic bytes check, quarantine before download, malware scanning process appropriate to file types, no SVG/HTML/script/executable; JPEG/PNG safe re-encoded preview, MP4 inspect actual codec/duration/size in worker or controlled offline; signed URLs short TTL and revocation. Never allow external URL fetching without validation. | type spoof, unauthorized token/path, oversize, foreign download denied |
| Oversell/races (B) | actual Postgres exclusion, atomic hold/commit/expiry, idempotency, optimistic version, transactional invariants | parallel tests on real PG |
| Unsafe site/content | internal readiness verified docs, expiry gates, owner approval, creative rights and sector clearance (confirm requirements), operator kill/hold switch and onsite escalation | expired site, rejected creative, payment/date state tests |
| False reporting | source event validation/dedup, no synthetic prod events, coverage vs missing data, documented outage, admin review and immutable revisions | unknown IDs/ref mismatch, duplicate, clock skew, missing interval tests |
| Provider/DB outage | safe error not fake success, outbox retry, backup/restore drills, protected preview and rollback, cost alarms; local CMS fallback on venue device (B) | simulated failure, restored backup, notification retry |

Use CSP frame-ancestors 'none' (unless vetted embedding required), X-Content-Type-Options nosniff, secure referrer-policy, permissions-policy disabling unnecessary camera/mic/geolocation, HSTS after confirmed HTTPS/domain. Strict CSP allow actual auth/Turnstile/fonts/assets; verify works in preview rather than copying unsafe wildcards. Never use robots.txt as auth. For private content Cache-Control: private, no-store, no CDN. Rate limiting needs reliable platform forwarded source (verify trust configuration; don't trust arbitrary X-Forwarded-For). Store HMAC not raw IP; avoid logging raw refs. Use DB atomic upsert; stale rows cleanup. Integration tests and redacted structured logs. Back office export only ADMIN and explicit filter/audit; protect against CSV formula injection ("=", "+", "-", "@", tabs and carriage return), no unsolicited marketing.

## Auth and upload implementation notes
**Implemented in Task 6 (0.6.0):** `/login` (Google only, no sign-up copy), `/admin` shell, sign-out, database sessions (7 days), per-request staff re-check, `Cache-Control: private, no-store` and `noindex` on `/login` and `/admin`. Page and layout gating is UX only; Route Handlers and services must call `requireStaff` or `guardStaffRoute`. Google enforces MFA on the account if the owner turns it on; the app cannot see or verify it and does not claim it. The live Google OAuth flow is untested in the development sandbox. See `docs/adr/0002-staff-auth-better-auth.md`.

Better Auth supported stable Next.js + PostgreSQL adapter; use provider-generated schema migration. Login handles OAuth redirect/callback state; only exact configured origins. On first sign-in no staff unless owner authenticates and invokes bootstrap script with verified identity id; bootstrap fails if already admin except idempotent repeat, never a browser endpoint. Configure session TTL (e.g. 7 days, short admin inactivity if supported; explicit sign-out, recheck active staff role/verified email each call); Google MFA required by operator policy, do not claim app enforces upstream MFA unless verified. Only verified invites consumed in B. Never send account credentials via email. If broader sign-in desired use stable verified magic link/OTP library in a separate decision; no custom cryptographic token/auth flow.

A uses approved local/repo public images or approved curated public store images only, no anonymous uploads. B uses separate private Blob store, configured per env; client upload avoids function body limits. Use provider's official client upload token/presigned callbacks with signature verification; authorize pathname and resource ID server-side, tie token/path to org asset record and expiry; cap initial JPEG/PNG ≤10 MB, silent MP4 ≤50 MB only after reliable validation path. Provider limits override. Verify actual server-side object metadata and bytes (magic number, content type, real dimensions, hash; inspect codec/duration using dedicated worker or controlled offline checks—not unbounded function). Until inspection passes, no rendering/download. Scanning/quarantine ops must be ready prior to enabling upload. Issue short-lived signed authorized downloads or secure fetch; do not store permanent public URLs of private invoices, creatives or permit documents. Record deletion/retention. Public promotional photos must be separate explicitly published assets with rights, no private store ACL bypass. 

## Physical media and CMS pilot (B)
Prefer venue-owned suitable display and existing signage CMS if supported; shortlist two or three tools by compatibility, actual offline cache/expiry, unique device credential, encrypted updates, playlist scheduling and health/log export, screen resolution orientation, cost and termination/data export. Choose only after venue/hardware and operator agreement. On-site specialist responsible for installation, power, mount, safety. Vercel hosts campaign/lead admin, not TV playback or a real-time long-running loop. A future custom player is separate application/service with offline storage, versioned signed manifests, bounded cache, per-device auth, revocation/expiry and event batching; separate spec and QA. No cameras or device tracking for audience measurement.

Operator workflow for wall
1. Verify site rights, location, valid approval, structural safety, contract and availability before publishing. 
2. Obtain cleared funds/approved creative/sector clearance before installation. Record booked period and wall production charges separately.
3. Qualified installer photographs dated installed face from agreed vantage (with permissions), record install date and inspections. If delayed/damaged create incident. Review evidence; show posting and removal dates, not estimated unique audience. Renewal/replace/remove per contract.

Operator workflow for screen
1. Confirm venue agreement, permitted display, commercial suitability, power/network, controller credentials, hours, orientation, resolution and approved slot capacity. Confirm display offline playback and support; per-device credentials do not reuse admin token.
2. Configure approved creative only, 10s still/silent video per contract; 8 paid + 2 host slots and 100s loop illustrative. Each actual playlist records version/device, creative ID→campaign line mapping, valid-from/to UTC, actual loop duration and local operating windows incl holidays. Record host/reserved slots; never sell them.
3. Verify playback using actual display and the CMS; record device mapping, playlist activation and time/approval. Fail-safe for withdrawn/expired creative: enforce local schedule/validity and approved fallback; if offline and urgent withdrawal required arrange manual site action. Offline cache does not authorize displaying expired/revoked ads. Venue power loss/restart test recovers authorized content; capture incident timeline.
4. Obtain actual vendor export (file or approved API once available), validate provider ID/campaign/creative/time/duration and reject unmatched or out-of-schedule. Store unique completed event IDs, ingest source/coverage; dedupe reruns; dry-run preview import summary and admin confirmation. Avoid excessive log volume; retain actual contract evidence and aggregate approved summaries.
5. Record service outages and cause, customer notification and documented make-good or pro-rated credit under contract. Host gets reconciled monthly statement based on collected attributable media receipts; manual settlement reference. No transfer from app.

### Delivery report formula (transparent assumptions)
Scheduled plays for a contracted single slot ≈ floor(total scheduled seconds / actual loop seconds) per operating window, summed over windows (or use exact playlist schedule if available). For 10 h/day × 30 days × 3600 / 100s loop = up to 10,800 scheduled plays **under uninterrupted, exact assumptions**. At 95% uninterrupted delivered interval, illustrative 10,260 (actual completes require valid logs). Completed plays = unique validated completed playback events for booked campaign+device+approved creative within contract window; negative records, duplicates/partials and unknown source excluded. Not unique viewers, impressions or sales. If CMS lacks event-level export, show vendor's aggregate as such with method/coverage; never generate fake per-play data. If no logs, show "Delivery count unavailable" and manual evidence; no 0 implies no play. Delivery rate only when planned and actual counts are comparable and coverage known; uptime = documented available scheduled seconds ÷ contracted seconds with unknown time disclosed; do not derive uptime solely from missing event count. Occupancy and delivery metrics separate. Wall: report posting/evidence dates, days covered and incidents, no fabricated view estimates.

## Notification delivery and the outbox cron

- **Triggers.** A new lead commits a `LEAD_CREATED` row (owner, `STAFF`) and, when the lead has an email, a `LEAD_ACK` row (`REQUESTER`, event key `lead.ack:<id>`) in the same transaction. After the response is sent, `POST /api/v1/leads` runs one bounded delivery attempt for that lead (5 second cap). Any failure there is logged without PII and never changes the 201.
- **Manual retry.** An admin can re-queue a `FAILED` row, or a `PENDING` row stuck for 15 minutes, from the lead page or `POST /api/v1/admin/outbox/:id/retry`. A row with a live lease is never touched. `attempt_count` is reset to 0, so a manually retried dead letter gets a full retry budget of 5 attempts. The provider idempotency key (the event key) is unchanged, so a repeat send is deduplicated by Resend within its idempotency window. The lead page action also checks that the row belongs to the lead being viewed, then makes one delivery attempt.
- **Cron.** `GET /api/cron/outbox` processes at most 25 due rows per call and returns counts only (`claimed`, `sent`, `retried`, `failed`, `leaseLost`). It answers 404 when `CRON_SECRET` is unset, and 401 unless `Authorization: Bearer <CRON_SECRET>` matches (compared as sha256 digests with `timingSafeEqual`). Responses are `Cache-Control: no-store`.
- **Vercel Cron wiring (not enabled in the repo).** There is deliberately no `vercel.json` cron entry. To turn it on, set `CRON_SECRET` (at least 32 random characters) in the Vercel project; Vercel sends it as the bearer token to cron invocations. Then add a `crons` entry with path `/api/cron/outbox` and a schedule. Frequency caveat: Hobby plans only allow daily cron jobs, so retries after a failed first attempt would wait up to a day. Pro plans allow per-minute schedules. On Hobby, use an external scheduler that can send the bearer header, or rely on the manual retry.
- **CSV export.** Cells that start with `=`, `+`, `-`, `@`, tab or CR are prefixed with a single quote, except a strict E.164 number (`^\+[0-9]{8,15}$`), which holds only `+` and digits and is kept as plain text so the phone column stays usable.

## Response headers and Content-Security-Policy (Task 10)

Headers are built by `src/lib/security-headers.ts` (unit tested) and applied by `headers()` in `next.config.ts`.

| Header | Value | Notes |
| --- | --- | --- |
| Content-Security-Policy | `default-src 'self'`, `script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`, `font-src 'self'`, `connect-src 'self' https://challenges.cloudflare.com`, `frame-src https://challenges.cloudflare.com`, `form-action 'self'`, `base-uri 'self'`, `frame-ancestors 'none'`, `object-src 'none'` | `upgrade-insecure-requests` only when `APP_ENV=production`. `next dev` adds `'unsafe-eval'` and websockets for HMR. |
| X-Content-Type-Options | `nosniff` | |
| Referrer-Policy | `strict-origin-when-cross-origin` | |
| Permissions-Policy | camera, microphone, geolocation, payment and usb disabled | |
| X-Frame-Options | `DENY` | Matches `frame-ancestors 'none'`. |
| Cross-Origin-Opener-Policy | `same-origin` | Assumes the Google sign-in is a full-page redirect (it is: Better Auth redirects, no popup). If a popup flow is added, use `same-origin-allow-popups`. |
| Strict-Transport-Security | `max-age=31536000` | Only when `APP_ENV=production`. No `includeSubDomains` and no `preload`: both need an owner decision about subdomains and are hard to undo. |
| Cache-Control | `private, no-store` | `/admin`, `/login`, `/api/v1/admin/*`, `/api/auth/*`, `/api/cron/*`. |

### Why `script-src` has `'unsafe-inline'`

Next.js 16 (docs: `app/guides/content-security-policy`) supports strict CSP only with a per-request nonce, set by `proxy.ts`. A nonce forces every page to render dynamically, which turns off static rendering for the whole public site. The public pages are static, so the policy is a static header and `script-src` must allow the inline hydration scripts Next emits. The other directives still bound an injected script: no remote script host except Cloudflare Turnstile, no plugins, no `<base>` change, forms post only to this origin, and the site cannot be framed. No page renders user-supplied HTML (JSON-LD is escaped, lead text is rendered as text). Revisit with nonces or SRI if that changes.

### Turnstile and the CSP

The CSP entries for Turnstile (`script-src`, `frame-src`, `connect-src` for `https://challenges.cloudflare.com`) follow Cloudflare's published CSP guidance. The real widget script cannot be loaded in the build sandbox (no external network), so this has **not** been exercised end to end. The Playwright suite proves zero CSP violations with the offline test adapter. Before launch the founder checklist should include: open `/request-quote` on the preview deployment with the real site key, watch the browser console for CSP errors, and complete one challenge.

### Zod and `unsafe-eval`

Zod 4 probes `new Function("")` to enable fast parsers. The probe is caught but still reports a CSP violation under a policy without `'unsafe-eval'`. The browser form bundle imports `src/lib/zod-jitless.ts` first, which sets `z.config({ jitless: true })`. Behaviour is the same; the server keeps the default.

### Verification

- `src/lib/security-headers.test.ts`: header builder.
- `tests/e2e/security.spec.ts`, `tests/e2e/leads/security.spec.ts`, `tests/e2e/catalog/security.spec.ts`: headers on the production build, and a `securitypolicyviolation` plus console listener over public, form (with submit), login, admin and catalog pages. This found the Zod probe above before it shipped.
- `tests/e2e/leaks.spec.ts`: `.next/static` of all three builds holds no secret names, no generated secret values, no ORM or driver markers and only the intended `NEXT_PUBLIC_*` names. Finding: better-auth's client bundle contains the bare names `BETTER_AUTH_SECRET`, `NEXT_PUBLIC_AUTH_URL` and `NEXT_PUBLIC_BETTER_AUTH_URL` inside its lazy env helper. They carry no value (a browser has no `process.env`), so the test tolerates exactly that shape and nothing else.
- `tests/e2e/catalog/security.spec.ts`: `/locations`, a placement page, `/api/v1/placements` and `/sitemap.xml` never contain a site's internal name, private address or private contact.
- `tests/integration/log-pii.test.ts`: admin list, detail, note, update and export flows (and their failure paths) write no names, emails, phones, briefs or notes to the console. Lead submission logging is covered in `tests/integration/leads.test.ts`.

### Honeypot field

The lead form contains one hidden text input named `fld_q7` (id `f-trap`) inside an `aria-hidden` wrapper, positioned off screen, with `tabindex="-1"` and `autocomplete="off"`. The name carries no meaning, so browsers and password managers do not autofill it. The API property stays `honeypot`; a non-empty value is rejected with the generic response and nothing is stored. `tests/e2e/leads/a11y.spec.ts` asserts the attributes and `tests/e2e/leads/forms.spec.ts` the rejection.

### Better Auth rate limiting

Better Auth 1.7.31 rate limits `/api/auth/*` by IP, on by default only in production, with in-memory storage unless `rateLimit.storage` is `database` (needs a `rateLimit` table) or `secondary-storage` (needs a store with `increment`, such as Redis). Release A has neither: the table list is fixed by the migration contract and there is no cache service. So the default in-memory limiter applies per server instance and is not shared across serverless instances. The only unauthenticated auth endpoints start a Google sign-in redirect (no passwords, no email sending), so abuse cost is low. Mitigation: add a Vercel Firewall rate-limit rule on `/api/auth/*` (founder checklist). Revisit with a database-backed limiter when a later task changes the schema. Admin mutation endpoints are staff-only and protected by session, origin check and optimistic versions; per-staff 429 limiting was added in Task 11 (see Admin rate limiting below).

### Least-privilege production database role (Task 11)

Run the app as a role with `SELECT`, `INSERT`, `UPDATE`, `DELETE` on the application tables and nothing else: no `TRIGGER`, no `TRUNCATE`, no ownership, no DDL, not a superuser. Run migrations as a separate owner role through `DATABASE_MIGRATION_URL`. Then a compromised or buggy app process cannot drop or disable the append-only triggers on `audit_event` and `lead_note`, cannot truncate tables, and cannot change the schema. The GRANT statements are in `docs/05-deployment-and-qa.md` (Least-privilege runtime role) and `docs/preview-runbook.md`. `tests/integration/least-privilege-role.test.ts` verifies this against a real local PostgreSQL. It has not been verified on Neon, which is a founder step.

### Admin rate limiting (Task 11)

The shared admin route wrapper (`src/modules/admin/http.ts`, `rate-limit.ts`) limits each staff user to 120 mutations per minute (POST, PATCH, PUT, DELETE) and 10 lead exports per minute. Counters use the `rate_limit_window` table keyed by an HMAC of the staff user id with `RATE_LIMIT_HMAC_SECRET`; purposes are `admin_mutation` and `admin_export`. A limited request gets 429, `Retry-After` and the `RATE_LIMITED` error envelope. When `RATE_LIMIT_HMAC_SECRET` is unset (local development only) limiting is skipped. Limits are per staff user and do not cross users (integration tested).

### CSV export cap

`GET /api/v1/admin/leads/export` returns at most 1000 rows (newest first) and records `capped` in its audit event. The admin leads page now has a download link and, when more leads match the current filters than the cap, a visible note saying so (`tests/e2e/leads/export-notice.spec.ts`).

### Dependency and secret checks

- `pnpm security:audit` runs `pnpm audit --prod --audit-level moderate`.
- `pnpm security:secrets` runs `scripts/scan-secrets.ts`, a dependency-free scan for private keys, common provider tokens, database URLs with passwords and literal values assigned to this project's secret variables. It skips `node_modules`, `.next*`, `.pnpm-store` and lock files; a line can opt out with `secret-scan: allow` plus a reason (used for four synthetic test fixtures). It does not replace GitHub secret scanning.
- Result on this branch: audit of production dependencies reports no known vulnerabilities. A full `pnpm audit` (including dev dependencies) reports one moderate advisory, GHSA-67mh-4wv8-2f99 in `esbuild <=0.24.2`, reached only through `drizzle-kit > @esbuild-kit/esm-loader`. It is a development server issue in a CLI tool that never runs in production. Clearing it needs a drizzle-kit release that drops `@esbuild-kit`.

### Task 10 verification results (this branch)

| Command | Result |
|---|---|
| `pnpm lint`, `pnpm typecheck` | pass |
| `pnpm test` | 27 files, 261 tests pass |
| `pnpm test:integration` | 13 files, 178 tests pass |
| `pnpm build` | succeeds |
| `pnpm test:e2e` | 122 passed, 34 skipped (screenshot specs, run only with `SCREENSHOTS=1`) |
| `pnpm security:audit` | no known vulnerabilities (production) |
| `pnpm security:secrets` | 256 files, 12 patterns, no matches |

### Creative storage and upload (B6, 0.17.0)

Implemented as in `docs/adr/0010`: scoped short-lived upload token, direct upload, magic byte, dimension and SHA-256 inspection, JPEG and PNG up to 10 MB only, MP4 and SVG refused, quarantine with a scan gate that blocks by default, audited admin override, verified-only same-origin downloads with `nosniff` and `private, no-store`, no permanent public URL, bounded purge. Quarantine retention default 14 days is a proposal awaiting founder approval. **Not verified:** real Vercel Blob and real malware scanning (only test adapters ran).
