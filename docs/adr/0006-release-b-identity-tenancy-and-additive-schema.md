# ADR 0006: Release B identity, tenant scoping and additive schema

Status: accepted where the spec is explicit; open items listed

## Identity and membership (spec is explicit)
- Advertisers use the same Better Auth `user` table as staff (docs/03: no duplicate auth identity). Staff and advertiser roles are separate tables: `staff` (A) and `membership` (B). A user can be neither, either or both.
- No self-enrolment. An ADMIN creates an `invitation` for an intended verified email. The token is random, only its hash is stored (`nonce_hash` UNIQUE), expiry is short, and it is single use (`consumed_at`). Consumption requires an authenticated session whose verified email matches `intended_verified_email`, and creates the membership in the same transaction. An invitation never creates or elevates staff access.
- Membership roles: `ADVERTISER_ADMIN`, `ADVERTISER_VIEWER`; status `ACTIVE`/`REVOKED`. Every request looks up an ACTIVE membership; nothing is cached across requests.
- Sign-in method for advertisers: spec says Google invite first, with a manual fallback. The final choice is an owner decision (docs/06). B1 stores no credentials.
- Existing `user`, `session`, `account`, `verification` tables are not changed (they are Better Auth managed, ADR 0002).

## Tenant scoping (spec is explicit)
- Every advertiser-readable row is reachable through `organization_id` in SQL (a join or a column), never from a client-supplied org id.
- A resource of another organization returns 404, never 403, so existence is not disclosed.
- Policy lives in services, not UI. Enforcement is built in B2; B1 only provides the keys and indexes that make the SQL filters possible (for example `org_id` on `quote`, `booking`, `file_asset`, `membership`).
- PostgreSQL row level security is not in the spec and is not introduced. Owner may ask for it as defense in depth later.

## Do Release A tables need additive changes?
| A table | Finding | Recommendation |
|---|---|---|
| `lead` | Spec: "Existing lead is linked to organization on qualification; do not auto-merge by contact". `lead` has free text `organization` and no organization FK. `quote` carries `lead_id` and `org_id`, so the link can live on the B side. | B1 adds no column to `lead`. Linking is an explicit audited admin action in a later task. If a direct link is wanted, add a nullable `lead.organization_id` FK as a separate additive migration. Owner decision. |
| `lead.budget_range` | Enum text with a CHECK constraint. B quote amounts are integer pesewas snapshots. Budget range is a requester hint, not a price. | No change. Never derive a quote amount from it. |
| `site`, `placement` | `placement.capacity` is a single integer; wall capacity is checked to be 1. B needs one `inventory_unit` row per sellable wall or paid slot, plus reserved non-sellable host units. The unit set must match the approved capacity. | B1 adds `inventory_unit` referencing `placement`. No A column change. Keeping unit count equal to approved capacity is a service rule in B3. Do not auto-create units in a migration for existing placements, since none is approved for sale. |
| `readiness_record`, `public_settings` | Already model rights, approvals and expiry. | No change. B3 reads them to gate unit creation and quote validity. |
| `audit_event`, `outbox`, `idempotency` | Reusable for B mutations and notifications. | No change in B1. New audit actions and outbox kinds are added by the tasks that need them. |

## B tables (docs/03 "Release B tables")
organization, membership, invitation, inventory_unit, quote, quote_line, booking, booking_line, reservation, creative_version, file_asset, invoice, payment_record, delivery_event, evidence, incident, report, settlement. B1 implements these additively with a custom migration for btree_gist, the EXCLUDE constraint, CHECKs and immutability triggers.

## Open items for the schema task (B1) to resolve and record
- `delivery_event` unique scope: docs/03 says "external_event_id UNIQUE within source+device". Use a unique index on (source_system, device_ref, external_event_id).
- `creative_version` `version_no` is "per scope UNIQUE" where scope is booking or booking line. Because `booking_line_id` is optional, use a partial or expression unique index. Decide and document in the migration.
- `reservation` owner rules: HELD owns a `quote_line`, COMMITTED owns a `booking_line`. Use a CHECK that exactly the matching owner column is set for each active state.
- Date ranges use `date` columns, [start, end), interpreted in Africa/Accra (docs/03 conventions).
- Money is integer pesewas, currency GHS, matching A.

## B1 resolutions (migrations 0002 and 0003, release 0.12.0)
- `delivery_event`: unique index on (source_system, device_ref, external_event_id). Rows are not append-only yet, because docs/03 does not say how corrections or validation updates work. `booking_line_id` and `creative_version_id` are nullable so unmatched events can be stored, but a creative version requires a booking line.
- `creative_version`: `version_no` is unique per (booking_id, coalesce(booking_line_id, nil uuid), version_no), an expression unique index. A composite foreign key (booking_line_id, booking_id) to `booking_line(id, booking_id)` makes a line belong to the same booking. Bytes (file, hash, mime, dimensions, numbering, uploader) are immutable by trigger. It references `file_asset` rather than a free `file_ref`.
- `reservation`: CHECK `reservation_owner_check`. HELD: quote line, expiry, no booking line. COMMITTED: booking line only, no quote line, no expiry. RELEASED: exactly one owner. EXPIRED: quote line only. Provenance of a commitment is `booking_line.quote_line_id`. Partial unique indexes stop one line from holding or committing the same unit twice. A trigger rejects active rows on units that are not sellable, not ACTIVE, or outside their active window. HOST units are non-sellable by CHECK on the unit key.
- Dates are `date` columns, half open [start, end). The exclusion constraint is exactly the docs/03 text.
- No A table was changed. `lead` gets no organization column (see the table above): `quote.lead_id` and `quote.organization_id` carry the link.
- Not enforced in SQL (service rules, B3 and later): quote totals equal the sum of lines, unit count equals approved capacity, a line with a null placement is only allowed on a conditional quote, readiness and quote validity re-checks, hold expiry sweeps, and payment status derivation.
- Open owner items remain in `docs/release-b-readiness.md` (Neon `btree_gist`, customer sign-in method, hold duration, tax and settlement rules).
