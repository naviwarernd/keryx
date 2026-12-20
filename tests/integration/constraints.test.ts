import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { expectPgError, insertLead, insertPlacement, insertSite, insertStaff, PG } from "./helpers/fixtures";

let database: TestDatabase;
const q = (text: string, values?: unknown[]) => database.pool.query(text, values);

beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

describe("unique constraints", () => {
  it("lead reference", async () => {
    const lead = await insertLead(database.pool);
    await expectPgError(insertLead(database.pool, { reference: lead.reference }), PG.unique, "lead_reference_key");
  });

  it("site slug and placement public slug", async () => {
    const siteId = await insertSite(database.pool, "unique-site");
    await expectPgError(insertSite(database.pool, "unique-site"), PG.unique, "site_slug_key");
    await insertPlacement(database.pool, siteId, { public_slug: "unique-placement" });
    await expectPgError(insertPlacement(database.pool, siteId, { public_slug: "unique-placement" }), PG.unique, "placement_public_slug_key");
  });

  it("idempotency scope+key allows the same key in another scope", async () => {
    const insert = (scope: string, key: string) =>
      q(`INSERT INTO idempotency (scope, key, payload_hash, expires_at) VALUES ($1, $2, 'h', now() + interval '48 hours')`, [scope, key]);
    await insert("leads", "k1");
    await insert("other", "k1");
    await expectPgError(insert("leads", "k1"), PG.unique, "idempotency_scope_key_key");
  });

  it("outbox event_key", async () => {
    const insert = () => q(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type) VALUES ('lead.created:1', 'LEAD_CREATED', '1', 'STAFF')`);
    await insert();
    await expectPgError(insert(), PG.unique, "outbox_event_key_key");
  });

  it("rate_limit_window hmac+purpose+window_start", async () => {
    const insert = (purpose: string) =>
      q(`INSERT INTO rate_limit_window (key_hmac, purpose, window_start, expires_at) VALUES ('hmac', $1, '2030-01-01T00:00:00Z', '2030-01-01T00:15:00Z')`, [purpose]);
    await insert("lead");
    await insert("other");
    await expectPgError(insert("lead"), PG.unique, "rate_limit_window_key");
  });

  it("only one current readiness row per site, placement and requirement, history allowed", async () => {
    const siteId = await insertSite(database.pool);
    const insert = (status: string) =>
      q(`INSERT INTO readiness_record (site_id, requirement_type, status) VALUES ($1, 'RIGHTS', $2)`, [siteId, status]);
    await insert("PENDING");
    await expectPgError(insert("PENDING"), PG.unique, "readiness_current_key");
    await insert("REVOKED");
    await insert("EXPIRED");
  });
});

describe("check constraints", () => {
  it("rejects negative pesewas and unapproved price flag without a price", async () => {
    const siteId = await insertSite(database.pool);
    await expectPgError(insertPlacement(database.pool, siteId, { price_pesewas: -1 }), PG.check, "placement_price_check");
    await expectPgError(insertPlacement(database.pool, siteId, { price_publish_approved: true }), PG.check, "placement_price_approval_check");
    await insertPlacement(database.pool, siteId, { price_pesewas: 0 });
  });

  it("rejects bad placement capacity, format fields and incomplete READY specs", async () => {
    const siteId = await insertSite(database.pool);
    await expectPgError(insertPlacement(database.pool, siteId, { capacity: -1 }), PG.check, "placement_capacity_check");
    await expectPgError(insertPlacement(database.pool, siteId, { capacity: 2 }), PG.check, "placement_wall_capacity_check");
    await expectPgError(insertPlacement(database.pool, siteId, { resolution_width_px: 1920 }), PG.check, "placement_format_fields_check");
    await expectPgError(insertPlacement(database.pool, siteId, { state: "READY" }), PG.check, "placement_ready_specs_check");
    await insertPlacement(database.pool, siteId, { state: "READY", width_mm: 4000, height_mm: 2000 });
    await expectPgError(
      insertPlacement(database.pool, siteId, { format: "SCREEN", capacity: 8, state: "READY", resolution_width_px: 1920, resolution_height_px: 1080 }),
      PG.check,
      "placement_ready_specs_check",
    );
  });

  it("rejects invalid lifecycle states and slugs", async () => {
    await expectPgError(q(`INSERT INTO site (internal_name, public_title, slug, type_context, area, city, state) VALUES ('a','a','bad-state','v','a','c','LIVE')`), PG.check, "site_state_check");
    await expectPgError(insertSite(database.pool, "Bad Slug"), PG.check, "site_slug_format_check");
  });

  it("rejects bad lead state, contact, dates, phone and reference format", async () => {
    await expectPgError(insertLead(database.pool, { state: "DONE" }), PG.check, "lead_state_check");
    await expectPgError(insertLead(database.pool, { normalized_email: null }), PG.check, "lead_contact_check");
    await insertLead(database.pool, { normalized_email: null, phone_e164: "+233201234567" });
    await expectPgError(insertLead(database.pool, { phone_e164: "0201234567" }), PG.check, "lead_phone_format_check");
    await expectPgError(insertLead(database.pool, { requested_start: "2030-01-01" }), PG.check, "lead_dates_check");
    await expectPgError(insertLead(database.pool, { requested_start: "2030-02-01", requested_end: "2030-01-01" }), PG.check, "lead_dates_check");
    await insertLead(database.pool, { requested_start: "2030-01-01", requested_end: "2030-02-01" });
    await expectPgError(insertLead(database.pool, { reference: "kx-1234" }), PG.check, "lead_reference_format_check");
    await expectPgError(insertLead(database.pool, { budget_range: "HUGE" }), PG.check, "lead_budget_check");
  });

  it("rejects readiness NOT_REQUIRED without a reason and VERIFIED without verifier or expiry", async () => {
    const siteId = await insertSite(database.pool);
    await expectPgError(
      q(`INSERT INTO readiness_record (site_id, requirement_type, status) VALUES ($1, 'SAFETY', 'NOT_REQUIRED')`, [siteId]),
      PG.check,
      "readiness_not_required_reason_check",
    );
    await q(`INSERT INTO readiness_record (site_id, requirement_type, status, not_required_reason) VALUES ($1, 'SAFETY', 'NOT_REQUIRED', 'Painted wall, no electrics')`, [siteId]);
    const staffId = await insertStaff(database.pool);
    await expectPgError(
      q(`INSERT INTO readiness_record (site_id, requirement_type, status, verified_by, verified_at) VALUES ($1, 'RIGHTS', 'VERIFIED', $2, now())`, [siteId, staffId]),
      PG.check,
      "readiness_verified_check",
    );
  });

  it("rejects bad outbox state, negative attempts and invalid audit actor", async () => {
    await expectPgError(q(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type, state) VALUES ('e-bad', 'k', 'r', 'STAFF', 'DONE')`), PG.check, "outbox_state_check");
    await expectPgError(q(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type, attempt_count) VALUES ('e-neg', 'k', 'r', 'STAFF', -1)`), PG.check, "outbox_attempt_count_check");
    await expectPgError(q(`INSERT INTO audit_event (actor_type, entity_type, entity_id, action) VALUES ('USER', 'lead', '1', 'x')`), PG.check, "audit_event_actor_id_check");
  });

  it("rejects notes over 4000 characters and empty notes, accepts exactly 4000", async () => {
    const staffId = await insertStaff(database.pool);
    const lead = await insertLead(database.pool);
    const note = (body: string) => q(`INSERT INTO lead_note (lead_id, author_staff_id, body) VALUES ($1, $2, $3)`, [lead.id, staffId, body]);
    await note("a".repeat(4000));
    await expectPgError(note("a".repeat(4001)), PG.check, "lead_note_body_check");
    await expectPgError(note(""), PG.check, "lead_note_body_check");
  });
});

describe("append-only tables and immutability", () => {
  it("lead_note rejects UPDATE, DELETE and TRUNCATE", async () => {
    const staffId = await insertStaff(database.pool);
    const lead = await insertLead(database.pool);
    await q(`INSERT INTO lead_note (lead_id, author_staff_id, body) VALUES ($1, $2, 'first')`, [lead.id, staffId]);
    await expectPgError(q(`UPDATE lead_note SET body = 'edited'`), PG.integrity);
    await expectPgError(q(`DELETE FROM lead_note`), PG.integrity);
    await expectPgError(q(`TRUNCATE lead_note`), PG.integrity);
    expect((await q(`SELECT body FROM lead_note WHERE lead_id = $1`, [lead.id])).rows).toEqual([{ body: "first" }]);
  });

  it("audit_event rejects UPDATE, DELETE and TRUNCATE", async () => {
    await q(`INSERT INTO audit_event (actor_type, entity_type, entity_id, action) VALUES ('SYSTEM', 'lead', '1', 'lead.created')`);
    await expectPgError(q(`UPDATE audit_event SET action = 'x'`), PG.integrity);
    await expectPgError(q(`DELETE FROM audit_event`), PG.integrity);
    await expectPgError(q(`TRUNCATE audit_event`), PG.integrity);
    expect((await q(`SELECT count(*)::int AS n FROM audit_event`)).rows[0].n).toBeGreaterThan(0);
  });

  it("lead consent, source, reference and type are immutable, mutable fields still update", async () => {
    const lead = await insertLead(database.pool, { utm_source: "newsletter" });
    for (const [column, value] of [
      ["consent_version", "v2"],
      ["consent_ack_at", "2001-01-01T00:00:00Z"],
      ["marketing_opt_in_at", "2001-01-01T00:00:00Z"],
      ["utm_source", "other"],
      ["utm_medium", "other"],
      ["utm_campaign", "other"],
      ["reference", "KX-ABCDEFGH"],
      ["type", "HOST"],
      ["created_at", "2001-01-01T00:00:00Z"],
    ] as const) {
      await expectPgError(q(`UPDATE lead SET ${column} = $1 WHERE id = $2`, [value, lead.id]), PG.integrity);
    }
    const updated = await q(`UPDATE lead SET state = 'CONTACTED', version = version + 1 WHERE id = $1 RETURNING state, version`, [lead.id]);
    expect(updated.rows[0]).toEqual({ state: "CONTACTED", version: 2 });
  });
});

describe("public_settings singleton", () => {
  it("allows only id = 1 and a single row", async () => {
    await q(`INSERT INTO public_settings DEFAULT VALUES`);
    await expectPgError(q(`INSERT INTO public_settings (id) VALUES (2)`), PG.check, "public_settings_singleton_check");
    await expectPgError(q(`INSERT INTO public_settings (id) VALUES (1)`), PG.unique);
    expect((await q(`SELECT count(*)::int AS n FROM public_settings`)).rows[0].n).toBe(1);
  });
});
