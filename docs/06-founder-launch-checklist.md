# Founder decisions and release sign-off
No placeholder facts are approved merely because the developer generated them. Default private preview, live intake and inventory disabled.

## Before Kiro starts (non-blocking for A0)
- [ ] Approve architecture: one Next.js app, Neon/Drizzle, Better Auth/Google, Resend, Turnstile, Tailwind, Vercel. Record alternatives via ADR.
- [ ] Confirm proposed domain/handle keryxads and masterbrand KERYX; check name, trademark and actual purchase independently. Preserve supplied logo; no fake registration seal.
- [ ] Confirm intended repo owner (private), owner account(s), initial staff identity, development auth account and Vercel organization. User alone enters secrets in provider dashboards; no credentials in chat/repo. Confirm scope and costs of tools.
- [ ] Keep final brand kit in [Brand Assets](https://drive.google.com/drive/folders/1C6qkwvbZQbo0qm5J3w5IdvumenZibaBD); proposed type and tagline are already in kit. Approve marketing photos/illustrations and rights, or use transparent truthful empty state.

## Staff sign-in setup (Task 6)
- [ ] In Google Cloud Console create an OAuth client (type: Web application). Enter the client ID and secret only in the provider dashboard or environment settings, never in chat or the repo.
- [ ] Add authorized redirect URIs for each environment: `http://localhost:3000/api/auth/callback/google` (local), `https://<preview host>/api/auth/callback/google` (preview) and `https://<production domain>/api/auth/callback/google` (production). Set `BETTER_AUTH_URL` to the matching origin per environment.
- [ ] Set `BETTER_AUTH_SECRET` (32+ random characters, different from `RATE_LIMIT_HMAC_SECRET`), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` per environment.
- [ ] Turn on 2-Step Verification (MFA) for the admin Google account. Google enforces it; the app does not check or claim it.
- [ ] Sign in once at `/login` with that account (you will see the denial state, which is expected), then run `pnpm admin:bootstrap --email <that verified email>` against the target database.
- [ ] Note: the live Google flow could not be exercised in the development sandbox. Verify it yourself in preview before relying on it.

## Before real data or live marketing/lead capture (A1)
- [ ] Confirm business registration/name/legal form and principal address, applicable ORC/GRA/BOP/employer obligations and lawful ability to advertise. Obtain Ghana DPC registration and guidance, actual privacy policy, methods for requests/corrections/deletion, legitimate basis and optional marketing consent, processor/cross-border assessment, retention policy. Confirm privacy contact; no personal details fabricated.
- [ ] Confirm actual contact email/WhatsApp/phone, business email verified domain, owner notification address and approved copy/expectation. No real lead capture or tracking before approvals; disable tracking by default.
- [ ] Confirm public test rates or leave hidden, no taxes or quote discount assumptions published until reviewed. Confirm initial service areas are prospective, not live.
- [ ] Approve Vercel commercial plan, spend management, DB region/backup terms, provider accounts; test DNS/SSL canonical and OAuth callbacks, verified email sender, Turnstile.
- [ ] Review preview and test results, accessibility, load, auth, data segregation, retention, DB backup and restore, incident owner. Separate test and production data. Run a test enquiry only with approved data and audit cleanup. Approve enabling ENABLE_PUBLIC_LEADS explicitly.
- [ ] Launch with truthful empty locations state if none approved. If real listings available, verify rights/permissions/photos/actual specs/price and enable inventory gate separately.

## Before building and operating Release B
- [ ] Validate market interest/presales and founder workload: Phase 1 targets one approved wall and one contracted indoor screen, three distinct paying advertisers in 90 days; five committed screen slots or equivalent before hardware purchase. Conditional proposals only before approvals. No substantial equipment purchases based solely on software.
- [ ] Verify actual Ghana MMDA classification/permit, owner authority and signed rights/site and host agreement, safety/electrical/structural inspection, insurance and road clearance where applicable, quote prices and content sector clearance. Choose pilot installation and qualified supplier/field contact. Record expiry and applicable not-required rationale. 
- [ ] Approve actual placement dimensions, display hours/orientation, paid/host slot counts, contracted dates, quote terms/tax, production charges, payment verification workflow, cancellation/outage/refund/make-good; confirm host share and statement allocation.
- [ ] Choose hosted CMS with device/hardware, offline scheduling and recovery, log export/coverage, device-specific credentials, safe expired/revoked content handling. Conduct actual field test; do not assume CMS API access or custom player.
- [ ] Approve advertiser sign-in method (Google invite first/manual fallback), upload file type/size, scanning/quarantine and privacy/retention, signed media rights and regulated sector clearance.
- [ ] Authorize second Kiro spec, review code/tests and real readiness before enabling portal. Field acceptance with one real approved placement and authorized advertiser; detailed actual delivery report. No invoice marked paid from uploaded screenshot; verify cleared funds.
- [ ] Re-evaluate site economics and operating contribution from real collections, reported reliability and renewals before more screens, outdoor billboards, online media or programmatic integrations.

## Decision log / approval template
Date | Decision | Owner | Evidence/Link | Status (proposed/approved/blocked)
Record exceptions, dates, and next review. This spec is proposed technical implementation; no supplier contracts, payments, registrations or deployments have yet been performed.

## Email delivery (Task 9)
- [ ] Verify the sending domain in Resend and publish the SPF and DKIM records it gives you. Not done by the code.
- [ ] Create a Resend API key and set `RESEND_API_KEY` in Vercel environment variables only (never in the repo or logs).
- [ ] Set `EMAIL_MODE=resend`, `EMAIL_FROM` (an address on the verified domain) and `LEAD_NOTIFICATION_TO` (the owner mailbox). Production refuses to start without all three, and refuses `EMAIL_MODE=log`.
- [ ] After deploy, submit one real test lead and confirm both the owner email and the acknowledgement arrive. The Resend integration was only tested with a mocked HTTP layer (ADR 0003).
- [ ] Check `/admin` Notifications counters and `/admin/outbox` after the test lead: it should show Sent, and the "pending over 30 minutes" alert should be absent. Retry anything Failed from the lead page or the outbox page.
- [ ] Optional: set `CRON_SECRET` and schedule `GET /api/cron/outbox` (see `docs/04-security-and-operations.md`).

## Preview deployment (Task 11)
Repository-side readiness is done (v0.11.0). The deployment itself is a founder step. Follow `docs/preview-runbook.md`; evidence and gaps are in `docs/release-a-verification.md`.
- [ ] Create the private Vercel project with Deployment Protection on Preview.
- [ ] Create a separate Neon preview project with migrator and least-privilege app roles.
- [ ] Set Preview variables (EMAIL_MODE=log, APP_ENV=preview, flags false) and a separate Google OAuth client.
- [ ] Run `pnpm db:migrate`, `pnpm db:seed:preview` and `pnpm admin:bootstrap` against the preview database.
- [ ] Run the smoke tests, noindex checks and acceptance checklist in the runbook.
- [ ] Rehearse backup and restore with the provider (not verified in the repository tests).
- [ ] Confirm the first CI run passes (the workflow has never executed).
