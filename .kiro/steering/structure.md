---
inclusion: always
---
# Proposed repository structure
```
src/
  app/
    (marketing)/         # public site, lead forms, products, resources
    (auth)/login/        # only auth UI
    (admin)/admin/       # server-authorized back office
    (portal)/portal/     # Release B; absent in A
    api/v1/              # public/admin/portal contracts; thin Route Handlers
    api/auth/[...all]/   # Better Auth
    api/cron/            # authenticated bounded outbox retry (if enabled)
    sitemap.ts robots.ts layout.ts globals.css
  components/           # accessible brand, form and shared UI primitives
  modules/
    identity/ leads/ catalog/ content/ notifications/ audit/  # A
    organizations/ quotes/ reservations/ bookings/
    creatives/ billing/ delivery/ reporting/ settlements/   # B
    # each: schema.ts, types.ts, service.ts, repo.ts, tests; UI only if needed
  lib/                  # DB wiring, auth/config, policy, validation, telemetry
  db/                   # migration config, schema entry, seed, bootstrap
public/brand/ public/icons/
drizzle/                # ordered SQL migrations incl raw exclusion constraint
tests/e2e/ tests/integration/
docs/ .kiro/
```
App routes depend on domain services; domain modules own tables and operations. Service methods accept explicit request context and perform authorization, not page-based trust. Avoid modules importing each other's repository internals; use narrow service/API contracts. Shared cross-module transactions use explicit `tx` parameter. A module is a capability boundary, not a microservice or a new npm package. Use one database initially. No speculative empty module stubs, no unimplemented /api routes, no placeholder nav entries. Create B modules only when Phase B approved.
