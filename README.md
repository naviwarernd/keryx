# Keryx website and media operations — Kiro handoff
Version 1.0 | 19 December 2026 | Implementation specification, not deployed software

## Objective
Build a high-quality public website that turns interest in Keryx's wall and indoor screen advertising into actionable advertiser and venue-partner enquiries. Start small, expand without replatforming. The Phase 1 launch scope is the authority: **one approved existing wall and one signed indoor digital screen venue**, first in an eastern Greater Accra cluster, only after rights/approvals and presales. No existing inventory, registration, customer, partnership or audience claim is assumed. Keryx is the visual brand; keryxads is the intended identifier. Domain keryxads.com is proposed, not confirmed as purchased.

## How to use this bundle
1. Create a new **private** Git repository (e.g. keryxads-web) and open an empty local working directory in Kiro. Extract this zip so the contents of Keryx_Website_Handoff/ are the repository root. Do not nest .kiro under another directory. Do not overwrite an existing repo blindly.
2. Review `docs/01-product-blueprint.md` and `docs/06-founder-launch-checklist.md`; resolve any launch-blocking configuration. Review the existing brand assets and preserve them (provided under public/brand and public/icons).
3. In Kiro open `.kiro/specs/keryx-lead-launch/requirements.md`, design.md and tasks.md. Use the prompt in `KIRO_START_HERE.md`. Have Kiro confirm requirements and execute tasks individually, in order. Do not accept a vague "done": require real DB persistence, real auth, validation, tests and a working production build. Never connect production credentials to unreviewed generated code.
4. Set up separate development/preview and production data; use the supplied `.env.example` contract. Read `docs/05-deployment-and-qa.md`. Do not deploy the application to production until owner sign-off and privacy readiness. GitHub -> Vercel is the intended deployment.
5. Once the landing site is working and demand is being validated, explicitly authorize the SECOND Kiro spec `.kiro/specs/keryx-pilot-operations/`. It delivers approved media availability, manual quote/booking/invoice, advertiser campaign portal and evidence. No custom player until an existing signage CMS is evaluated and the operational pilot warrants it.

## Map
| File or path | Purpose |
|---|---|
| KIRO_START_HERE.md | Copy-paste kickoff and operating constraints |
| .kiro/steering/product.md | Business identity and scope guardrails |
| .kiro/steering/tech.md | Stack, security and code conventions |
| .kiro/steering/structure.md | Repo and module boundaries |
| .kiro/specs/keryx-lead-launch/{requirements,design,tasks}.md | Release A, public lead-generator and private admin |
| .kiro/specs/keryx-pilot-operations/{requirements,design,tasks}.md | Release B, pilot operations; review only until authorized |
| docs/01-product-blueprint.md | Release plan, scope, actor journeys and gates |
| docs/02-ux-content-seo.md | Site map, brand, layouts, content and discovery |
| docs/03-data-and-api.md | Data contract, API, authorization, state machines |
| docs/04-security-and-operations.md | Security, privacy, signage and operations |
| docs/05-deployment-and-qa.md | Vercel, DB, env, tests, rollback, observability |
| docs/06-founder-launch-checklist.md | Decisions that require founder input |
| public/brand/, public/icons/ | Selected production-ready logo variants and favicon assets |
| .env.example | Variable names and safe placeholders, not secrets |

All descriptions are proposed implementation decisions until approved by the founder. The current official source documents take priority over older GTM expansion assumptions; Release A is intentionally narrower than the first-live-campaign system. The principles and requirements remain authoritative even when a library version changes; record any necessary substitution in an architecture decision record (ADR), not a silent rewrite.

## Local setup (current state)
Prerequisites: Node 22 (see `.nvmrc`; Node 24 also runs locally with an engines warning) and pnpm 12 (`packageManager` in `package.json`).

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # no secrets are needed to build or run the placeholder page
pnpm dev
```

Scripts that exist: `dev`, `build`, `start`, `lint`, `typecheck`, `test` (Vitest unit tests).

Not built yet: database and migrations, auth, lead forms, admin, notifications, integration and Playwright tests. The only page is a pre-launch placeholder, and the site is `noindex` unless `APP_ENV=production`. Stack versions and directory boundaries are recorded in `docs/adr/0001-stack-versions-and-directory-boundaries.md`.
