# ADR 0005: Release B platform verification (btree_gist, Neon, Blob)

Status: accepted for what was verified, open for what was not

## btree_gist
The reservation exclusion in docs/03 (`EXCLUDE USING gist (inventory_unit_id WITH =, daterange(start_date, end_date, '[)') WITH &&) WHERE (state IN ('HELD','COMMITTED'))`) needs `btree_gist` to compare a uuid with `=` inside a gist index.

| Provider | Result |
|---|---|
| embedded-postgres 18.7.0-beta.19 (tests) | Verified in FEAT-001: `CREATE EXTENSION btree_gist` gives version 1.8, and a gist EXCLUDE on (uuid, tstzrange) was created and accepted a row. A date range version has the same operator classes. |
| Neon (preview and production) | NOT verified. The sandbox has no network. Support must be checked against the Neon documentation and on a real Neon project. |

Decision: the migration uses `CREATE EXTENSION IF NOT EXISTS btree_gist` and the constraint is not weakened or replaced by application checks. If the extension is unavailable on a provider, the migration fails loudly and release stops. Owner action before any preview deploy of B: run the migration on the Neon preview project, and confirm the migrator role may create the extension (the least-privilege app role must not).

Test databases run on PostgreSQL 18 embedded. The `DATABASE_URL` targets may run another major version (docs/05 mentions a PG17 client), so the founder confirms the provider major version on Neon.

## Vercel Blob
The private Blob adapter, client upload tokens and signature-verified callbacks cannot be exercised in the sandbox (no network, no store, no token). Decision:
- B1 adds only the `file_asset` and `creative_version` tables. No Blob code is written in B0 or B1.
- When B6 is built, the storage layer sits behind a small interface with an in-memory or local-disk fake used only in tests. Tests prove authorization, state machine and validation, not Blob behavior. Real Blob behavior stays an unverified item in the readiness doc until the founder runs a preview upload.
- Scanning and quarantine readiness (docs/04) is a precondition to enabling uploads and is an owner item. The spec gives no scanner choice; this is an owner decision.

## Dependencies
No new dependencies. A Blob SDK would be a new dependency and needs its own approval in B6.
