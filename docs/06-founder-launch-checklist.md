# Founder decisions and release sign-off
No placeholder facts are approved merely because the developer generated them. Default private preview, live intake and inventory disabled.

## Before Kiro starts (non-blocking for A0)
- [ ] Approve architecture: one Next.js app, Neon/Drizzle, Better Auth/Google, Resend, Turnstile, Tailwind, Vercel. Record alternatives via ADR.
- [ ] Confirm proposed domain/handle keryxads and masterbrand KERYX; check name, trademark and actual purchase independently. Preserve supplied logo; no fake registration seal.
- [ ] Confirm intended repo owner (private), owner account(s), initial staff identity, development auth account and Vercel organization. User alone enters secrets in provider dashboards; no credentials in chat/repo. Confirm scope and costs of tools.
- [ ] Keep final brand kit in [Brand Assets](https://drive.google.com/drive/folders/1C6qkwvbZQbo0qm5J3w5IdvumenZibaBD); proposed type and tagline are already in kit. Approve marketing photos/illustrations and rights, or use transparent truthful empty state.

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
