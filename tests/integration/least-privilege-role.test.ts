import { randomBytes } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema";
import { parseEnv } from "../../src/lib/env";
import { addNote, updateLead } from "../../src/modules/leads/admin-service";
import { createLead } from "../../src/modules/leads/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { insertLead, insertSite, insertStaff, PG } from "./helpers/fixtures";
import { insertBookingFixture, insertQuoteFixture, insertQuoteLine, insertUnit, insertUser } from "./helpers/release-b";

/**
 * The recommended runtime role (see docs/05-deployment-and-qa.md): LOGIN, no ownership, no DDL, and only
 * SELECT/INSERT/UPDATE/DELETE on the app tables. Without TRIGGER and TRUNCATE privileges and without owning
 * the tables, the role cannot drop or disable the append-only triggers.
 */
const GRANTS = (role: string) => [
  `REVOKE CREATE ON SCHEMA public FROM PUBLIC`,
  `GRANT USAGE ON SCHEMA public TO ${role}`,
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
];

const ORIGIN = "https://keryx.example";
const ENV = parseEnv({
  APP_ENV: "development",
  APP_URL: ORIGIN,
  NEXT_PUBLIC_SITE_URL: ORIGIN,
  DATABASE_URL: "postgres://unused",
  ENABLE_PUBLIC_LEADS: "true",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  RATE_LIMIT_HMAC_SECRET: "r".repeat(40),
});

let database: TestDatabase;
let rolePool: Pool;
const role = `keryx_app_${randomBytes(4).toString("hex")}`;
const rolePassword = randomBytes(16).toString("hex");

beforeAll(async () => {
  database = await createMigratedDatabase();
  await database.pool.query(`CREATE ROLE ${role} LOGIN PASSWORD '${rolePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
  for (const statement of GRANTS(role)) await database.pool.query(statement);
  const url = new URL(database.url);
  url.username = role;
  url.password = rolePassword;
  rolePool = new Pool({ connectionString: url.toString(), max: 4 });
});

afterAll(async () => {
  await rolePool.end();
  await database.pool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`);
  await database.pool.query(`REVOKE ALL ON SCHEMA public FROM ${role}`);
  await database.drop();
  // Roles are cluster-wide: drop it after the database that referenced it.
  const { adminUrl } = await import("./helpers/database");
  const cleanup = new Pool({ connectionString: adminUrl(), max: 1 });
  try {
    await cleanup.query(`DROP ROLE IF EXISTS ${role}`);
  } finally {
    await cleanup.end();
  }
});

async function sqlState(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
  return "succeeded";
}

const PERMISSION_DENIED = "42501";
const INTEGRITY = "23000";

describe("least-privilege runtime role", () => {
  it("is neither superuser nor owner of any app table", async () => {
    const me = (await rolePool.query(`SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user`)).rows[0];
    expect(me).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false });
    const owned = (await rolePool.query(`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`)).rows[0].n;
    expect(owned).toBe(0);
  });

  it("cannot rewrite or delete audit events and lead notes (append-only triggers hold)", async () => {
    const leadRow = await insertLead(database.pool);
    await database.pool.query(`INSERT INTO audit_event (actor_type, entity_type, entity_id, action) VALUES ('SYSTEM', 'lead', $1, 'test.action')`, [leadRow.id]);
    const staffId = await insertStaff(database.pool);
    await database.pool.query(`INSERT INTO lead_note (lead_id, author_staff_id, body) VALUES ($1, $2, 'SYNTHETIC note')`, [leadRow.id, staffId]);

    expect(await sqlState(rolePool.query(`UPDATE audit_event SET action = 'tampered'`))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM audit_event`))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`UPDATE lead_note SET body = 'tampered'`))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM lead_note`))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`UPDATE lead SET reference = 'KX-AAAAAAAA' WHERE id = $1`, [leadRow.id]))).toBe(INTEGRITY);
  });

  it("is denied TRUNCATE and every kind of DDL, including dropping or disabling triggers", async () => {
    for (const table of ["audit_event", "lead_note", "lead"]) {
      expect(await sqlState(rolePool.query(`TRUNCATE ${table} CASCADE`)), `TRUNCATE ${table}`).toBe(PERMISSION_DENIED);
    }
    const ddl = [
      `CREATE TABLE intruder (id int)`,
      `DROP TRIGGER audit_event_append_only ON audit_event`,
      `DROP TRIGGER lead_note_append_only ON lead_note`,
      `ALTER TABLE audit_event DISABLE TRIGGER audit_event_append_only`,
      `ALTER TABLE audit_event DISABLE TRIGGER ALL`,
      `ALTER TABLE lead ADD COLUMN extra text`,
      `DROP TABLE audit_event`,
      `CREATE OR REPLACE FUNCTION keryx_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$`,
      `SET session_replication_role = replica`,
    ];
    for (const statement of ddl) expect(await sqlState(rolePool.query(statement)), statement).toBe(PERMISSION_DENIED);
    const triggers = (await database.pool.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('audit_event_append_only','lead_note_append_only') AND tgenabled = 'O'`)).rows[0].n;
    expect(triggers).toBe(2);
  });

  it("uses the Release B tables as that role: writes, exclusion constraint and immutability triggers hold", async () => {
    const f = await insertQuoteFixture(database.pool);
    const unitId = await insertUnit(database.pool, f.placementId, "WALL-1");
    const second = await insertQuoteLine(database.pool, f.quoteId, f.placementId);
    const hold = (line: string) =>
      rolePool.query(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, '2031-05-01', '2031-05-08', 'HELD', now() + interval '1 day')`, [unitId, line]);
    await hold(f.quoteLineId);
    expect(await sqlState(hold(second))).toBe("23P01");
    // B3: the unit guard trigger also fires for the restricted role.
    expect(await sqlState(rolePool.query(`UPDATE inventory_unit SET sellable = false WHERE id = $1`, [unitId]))).toBe(INTEGRITY);
    await rolePool.query(`UPDATE inventory_unit SET active_to = '2032-01-01' WHERE id = $1`, [unitId]);
    await rolePool.query(`INSERT INTO organization (display_name) VALUES ('SYNTHETIC role org')`);
    await rolePool.query(`UPDATE quote SET status = 'DRAFT' WHERE id = $1`, [f.quoteId]);

    // B4: the quote state machine and the draft-only line guard hold for the restricted role too.
    await database.pool.query(`UPDATE quote SET status = 'SENT', sent_at = now(), valid_until = now() + interval '1 day' WHERE id = $1`, [f.quoteId]);
    await rolePool.query(`UPDATE quote SET status = 'DECLINED', closed_at = now(), closed_reason = 'SYNTHETIC' WHERE id = $1`, [f.quoteId]);
    expect(await sqlState(rolePool.query(`UPDATE quote SET status = 'ACCEPTED', accepted_at = now() WHERE id = $1`, [f.quoteId]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`UPDATE quote_line SET quantity = 5 WHERE id = $1`, [f.quoteLineId]))).toBe(INTEGRITY);

    const b = await insertBookingFixture(database.pool);
    expect(await sqlState(rolePool.query(`UPDATE quote SET total_pesewas = 1, subtotal_pesewas = 1 WHERE id = $1`, [b.quoteId]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`UPDATE booking_line SET booked_quantity = 9 WHERE id = $1`, [b.bookingLineId]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM booking WHERE id = $1`, [b.bookingId]))).toBe(INTEGRITY);
  });

  it("is denied TRUNCATE on Release B tables and cannot drop or disable their triggers or the exclusion constraint", async () => {
    for (const table of ["reservation", "quote", "booking_line", "invoice", "payment_record", "payment_adjustment", "report"]) {
      expect(await sqlState(rolePool.query(`TRUNCATE ${table} CASCADE`)), `TRUNCATE ${table}`).toBe(PERMISSION_DENIED);
    }
    const ddl = [
      `ALTER TABLE reservation DROP CONSTRAINT reservation_active_exclusion`,
      `ALTER TABLE reservation DISABLE TRIGGER reservation_unit_guard`,
      `DROP TRIGGER inventory_unit_guard ON inventory_unit`,
      `DROP TRIGGER quote_accepted_immutable ON quote`,
      `DROP TRIGGER quote_state_machine ON quote`,
      `DROP TRIGGER quote_line_draft_only ON quote_line`,
      `DROP TRIGGER report_published_immutable ON report`,
      `DROP TRIGGER payment_record_state_machine ON payment_record`,
      `DROP TRIGGER payment_adjustment_guard ON payment_adjustment`,
      `ALTER TABLE invoice DISABLE TRIGGER invoice_totals_match_quote`,
      `DROP FUNCTION keryx_reject_changes_except() CASCADE`,
    ];
    for (const statement of ddl) expect(await sqlState(rolePool.query(statement)), statement).toBe(PERMISSION_DENIED);
    const enabled = (await database.pool.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('reservation_unit_guard','inventory_unit_guard','quote_accepted_immutable','quote_state_machine','quote_line_draft_only','report_published_immutable','payment_record_state_machine','payment_adjustment_guard','invoice_totals_match_quote') AND tgenabled = 'O'`)).rows[0].n;
    expect(enabled).toBe(9);
  });

  it("B9 delivery write paths work for the restricted role and its guards still fire", async () => {
    const b = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
    const one = async (sql: string, params: unknown[] = []) => (await rolePool.query(sql, params)).rows[0] as Record<string, string>;
    const sha = "b".repeat(64);
    const dev = await one(`INSERT INTO delivery_device_map (source_system, device_ref, placement_id, created_by) VALUES ('synthetic', 'SYNTH-DEVICE-R', $1, $2) RETURNING id`, [b.placementId, b.staffId]);
    await rolePool.query(`UPDATE delivery_device_map SET active = false, deactivated_at = now() WHERE id = $1`, [dev.id]);
    expect(await sqlState(rolePool.query(`UPDATE delivery_device_map SET device_ref = 'x' WHERE id = $1`, [dev.id]))).toBe(INTEGRITY);
    const batch = await one(
      `INSERT INTO ingestion_batch (batch_key, source_system, file_sha256, format, mapping, rows_parsed, rows_inserted, rows_duplicate, rows_rejected, reject_counts, coverage_start, coverage_end, known_gaps, created_by)
       VALUES ($1, 'synthetic', $1, 'CSV', '{}', 1, 1, 0, 0, '{}', '2031-01-01', '2031-01-02', '[]', $2) RETURNING id`,
      [sha, b.staffId],
    );
    await rolePool.query(`INSERT INTO delivery_coverage (ingestion_batch_id, booking_line_id, device_ref, covered_from, covered_to) VALUES ($1, $2, 'SYNTH-DEVICE-R', '2031-01-01', '2031-01-02')`, [batch.id, b.bookingLineId]);
    expect(await sqlState(rolePool.query(`UPDATE ingestion_batch SET rows_parsed = 5 WHERE id = $1`, [batch.id]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM ingestion_batch WHERE id = $1`, [batch.id]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM delivery_coverage WHERE ingestion_batch_id = $1`, [batch.id]))).toBe(INTEGRITY);
    // A report is drafted and published by the role; a published revision then refuses edits and deletes.
    const rep = await one(`INSERT INTO report (booking_id, period_start, period_end, source_coverage, metrics_snapshot) VALUES ($1, '2031-01-01', '2031-01-07', '{}', '{}') RETURNING id`, [b.bookingId]);
    await rolePool.query(`UPDATE report SET status = 'PUBLISHED', approved_by = $2, approved_at = now(), published_by = $2, published_at = now() WHERE id = $1`, [rep.id, b.staffId]);
    expect(await sqlState(rolePool.query(`UPDATE report SET metrics_snapshot = '{"x":1}' WHERE id = $1`, [rep.id]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM report WHERE id = $1`, [rep.id]))).toBe(INTEGRITY);
    // The role cannot drop the B9 guards.
    for (const statement of [`DROP TRIGGER ingestion_batch_append_only ON ingestion_batch`, `DROP TRIGGER evidence_final_immutable ON evidence`, `ALTER TABLE delivery_coverage DISABLE TRIGGER delivery_coverage_append_only`]) {
      expect(await sqlState(rolePool.query(statement)), statement).toBe(PERMISSION_DENIED);
    }
    expect(await sqlState(rolePool.query(`TRUNCATE ingestion_batch CASCADE`))).toBe(PERMISSION_DENIED);
  });

  it("B5 billing write paths work for the restricted role and its guards still fire", async () => {
    const b = await insertBookingFixture(database.pool);
    const one = async (sql: string, params: unknown[] = []) => (await rolePool.query(sql, params)).rows[0] as Record<string, string>;
    const inv = await one(
      `INSERT INTO invoice (booking_id, reference, terms_snapshot, tax_snapshot, subtotal_pesewas, tax_pesewas, total_pesewas, issued_by) VALUES ($1, 'INV-ROLE0001', '{}', '{}', 1000, 0, 1000, $2) RETURNING id`,
      [b.bookingId, b.staffId],
    );
    expect(await sqlState(rolePool.query(`INSERT INTO invoice (booking_id, reference, terms_snapshot, tax_snapshot, subtotal_pesewas, tax_pesewas, total_pesewas, issued_by) VALUES ($1, 'INV-ROLE0002', '{}', '{}', 5, 0, 5, $2)`, [b.bookingId, b.staffId]))).toBe("23505");
    const pay = await one(
      `INSERT INTO payment_record (invoice_id, method, provider, reference, normalized_reference, amount_pesewas, reported_at) VALUES ($1, 'BANK', 'SYNTHETIC-BANK', 'r1', 'R1', 600, now()) RETURNING id`,
      [inv.id],
    );
    await rolePool.query(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now(), clearance_ref = 'SYNTHETIC-EVIDENCE', version = version + 1 WHERE id = $1`, [pay.id, b.staffId]);
    expect(await sqlState(rolePool.query(`UPDATE payment_record SET state = 'REPORTED' WHERE id = $1`, [pay.id]))).toBe(INTEGRITY);
    await rolePool.query(`INSERT INTO payment_adjustment (invoice_id, payment_record_id, kind, amount_pesewas, reason, recorded_by) VALUES ($1, $2, 'REFUND', 100, 'SYNTHETIC', $3)`, [inv.id, pay.id, b.staffId]);
    expect(await sqlState(rolePool.query(`INSERT INTO payment_adjustment (invoice_id, payment_record_id, kind, amount_pesewas, reason, recorded_by) VALUES ($1, $2, 'REFUND', 501, 'SYNTHETIC', $3)`, [inv.id, pay.id, b.staffId]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`UPDATE payment_adjustment SET amount_pesewas = 1`))).toBe(INTEGRITY);
  });

  it("B10 host statement write paths work for the restricted role and the agreement, settlement and payout guards still fire", async () => {
    const staffId = await insertStaff(database.pool);
    const siteId = await insertSite(database.pool);
    const one = async (sql: string, params: unknown[] = []) => (await rolePool.query(sql, params)).rows[0] as Record<string, string>;
    const agr = await one(
      `INSERT INTO host_agreement (site_id, version, share_bps, effective_from, agreement_reference, signed_on, signed_confirmed, allocation_method, created_by) VALUES ($1, 1, 1500, '2031-01-01', 'SYNTHETIC-AGR', 'SYNTHETIC', true, 'SYNTHETIC', $2) RETURNING id`,
      [siteId, staffId],
    );
    expect(await sqlState(rolePool.query(`UPDATE host_agreement SET share_bps = 1 WHERE id = $1`, [agr.id]))).toBe(INTEGRITY);
    const st = await one(
      `INSERT INTO settlement (site_id, period_start, period_end, share_bps, attributable_receipts_pesewas, allocation_method, amount_due_pesewas, host_agreement_id, input_hash, calculator_version, snapshot, created_by) VALUES ($1, '2031-03-01', '2031-04-01', 1500, 1000, 'SYNTHETIC', 150, $2, $3, 'b10-1', '{}', $4) RETURNING id`,
      [siteId, agr.id, "e".repeat(64), staffId],
    );
    await rolePool.query(`UPDATE settlement SET amount_due_pesewas = 100, version = version + 1 WHERE id = $1`, [st.id]);
    await rolePool.query(`UPDATE settlement SET status = 'APPROVED', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1`, [st.id, staffId]);
    expect(await sqlState(rolePool.query(`UPDATE settlement SET amount_due_pesewas = 1 WHERE id = $1`, [st.id]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM settlement WHERE id = $1`, [st.id]))).toBe(INTEGRITY);
    await rolePool.query(`INSERT INTO settlement_payout (settlement_id, method, external_reference, paid_on, amount_pesewas, recorded_by) VALUES ($1, 'MOMO', 'SYNTHETIC-REF', '2031-04-05', 100, $2)`, [st.id, staffId]);
    await rolePool.query(`UPDATE settlement SET status = 'PAID', paid_at = now(), manual_paid_ref = 'SYNTHETIC-REF', version = version + 1 WHERE id = $1`, [st.id]);
    expect(await sqlState(rolePool.query(`UPDATE settlement_payout SET amount_pesewas = 1`))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`UPDATE settlement SET version = version + 1 WHERE id = $1`, [st.id]))).toBe(INTEGRITY);
  });

  it("B6 creative write paths work for the restricted role, purge deletes only unreferenced assets, and the immutability and scan gate hold", async () => {
    const b = await insertBookingFixture(database.pool);
    const one = async (sql: string, params: unknown[] = []) => (await rolePool.query(sql, params)).rows[0] as Record<string, string>;
    const user = await one(`SELECT id FROM "user" LIMIT 1`).catch(() => null);
    const uid = user?.id ?? (await insertUser(database.pool));
    const asset = await one(
      `INSERT INTO file_asset (organization_id, category, storage_key, mime, size_bytes, created_by, retention_until) VALUES ($1, 'CREATIVE', 'cr/role-test-1', 'image/png', 10, $2, now() + interval '7 days') RETURNING id`,
      [b.orgId, uid],
    );
    // The scan gate holds for the restricted role: no VERIFIED creative bytes without a clean scan or an override.
    expect(await sqlState(rolePool.query(`UPDATE file_asset SET status = 'VERIFIED', verified_at = now(), sha256 = $2 WHERE id = $1`, [asset.id, "a".repeat(64)]))).toBe("23514");
    await rolePool.query(`UPDATE file_asset SET status = 'VERIFIED', verified_at = now(), sha256 = $2, scan_status = 'CLEAN', scanned_at = now() WHERE id = $1`, [asset.id, "a".repeat(64)]);
    const v = await one(
      `INSERT INTO creative_version (booking_id, version_no, file_asset_id, sha256, mime, width_px, height_px, status, uploaded_by, rights_ack_at) VALUES ($1, 1, $2, $3, 'image/png', 4, 3, 'IN_REVIEW', $4, now()) RETURNING id`,
      [b.bookingId, asset.id, "a".repeat(64), uid],
    );
    await rolePool.query(`UPDATE creative_version SET status = 'REJECTED', decision_by = $2, decision_at = now(), rejection_reason = 'SYNTHETIC', version = version + 1 WHERE id = $1`, [v.id, b.staffId]);
    expect(await sqlState(rolePool.query(`UPDATE creative_version SET sha256 = $2 WHERE id = $1`, [v.id, "b".repeat(64)]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM creative_version WHERE id = $1`, [v.id]))).toBe(INTEGRITY);
    expect(PG.restrict).toContain(await sqlState(rolePool.query(`DELETE FROM file_asset WHERE id = $1`, [asset.id])));
    const stale = await one(`INSERT INTO file_asset (organization_id, category, storage_key, mime, size_bytes, created_by, status, retention_until) VALUES ($1, 'CREATIVE', 'cr/role-test-2', 'image/png', 10, $2, 'REJECTED', now() - interval '1 day') RETURNING id`, [b.orgId, uid]);
    expect((await rolePool.query(`DELETE FROM file_asset WHERE id = $1`, [stale.id])).rowCount).toBe(1);
    expect(await sqlState(rolePool.query(`TRUNCATE file_asset CASCADE`))).toBe(PERMISSION_DENIED);
    expect(await sqlState(rolePool.query(`DROP TRIGGER creative_version_immutable ON creative_version`))).toBe(PERMISSION_DENIED);
  });

  it("B5 booking operations write paths work for the restricted role and the state machine still fires", async () => {
    const b = await insertBookingFixture(database.pool);
    const t = (to: string) => rolePool.query(`UPDATE booking SET status = '${to}', version = version + 1 WHERE id = $1`, [b.bookingId]);
    expect(await sqlState(t("SCHEDULED"))).toBe(INTEGRITY);
    await rolePool.query(`INSERT INTO booking_schedule (booking_id, operating_window, device_reference, recorded_by) VALUES ($1, 'SYNTHETIC window', 'SYNTHETIC device', $2)`, [b.bookingId, b.staffId]);
    await rolePool.query(`INSERT INTO booking_gate_record (booking_id, gate, kind, reason, recorded_by) VALUES ($1, 'CREATIVE_APPROVED', 'MANUAL_RECORD', 'SYNTHETIC', $2)`, [b.bookingId, b.staffId]);
    await t("SCHEDULED");
    expect(await sqlState(t("COMPLETED"))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`DELETE FROM booking_gate_record WHERE booking_id = $1`, [b.bookingId]))).toBe(INTEGRITY);
    await rolePool.query(`INSERT INTO booking_activation (booking_id, activated_at, confirmed_by, evidence_note) VALUES ($1, now(), $2, 'SYNTHETIC')`, [b.bookingId, b.staffId]);
    await t("LIVE");
    expect(await sqlState(rolePool.query(`UPDATE booking_activation SET evidence_note = 'edited' WHERE booking_id = $1`, [b.bookingId]))).toBe(INTEGRITY);
    expect(await sqlState(rolePool.query(`TRUNCATE booking_activation CASCADE`))).toBe(PERMISSION_DENIED);
    expect(await sqlState(rolePool.query(`DROP TRIGGER booking_state_machine ON booking`))).toBe(PERMISSION_DENIED);
  });

  it("cannot reach the migration bookkeeping schema", async () => {
    expect(await sqlState(rolePool.query(`SELECT * FROM drizzle.__drizzle_migrations`))).toBe(PERMISSION_DENIED);
  });

  it("runs lead submission as that role (lead, outbox, audit, idempotency in one commit)", async () => {
    const roleDb = drizzle(rolePool, { schema });
    const response = await createLead(
      new Request(`${ORIGIN}/api/v1/leads`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-real-ip": "10.9.9.9", "idempotency-key": `lp-${Date.now()}-abcd` },
        body: JSON.stringify({
          type: "ADVERTISER",
          name: "SYNTHETIC Applicant",
          organization: "SYNTHETIC Brand",
          email: "role.test@example.test",
          interest: "SCREEN",
          area: "Adenta",
          privacyAcknowledged: true,
          privacyVersion: "v1",
          captchaToken: "TEST_ONLY",
        }),
      }),
      { env: () => ENV, db: () => roleDb as never, verifyTurnstile: async () => true, logSink: () => undefined },
    );
    expect(response.status).toBe(201);
    const reference = (response.body as { data: { reference: string } }).data.reference;
    const created = (await database.pool.query(`SELECT id FROM lead WHERE reference = $1`, [reference])).rows;
    expect(created).toHaveLength(1);
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM audit_event WHERE entity_id = $1`, [created[0].id])).rows[0].n).toBeGreaterThanOrEqual(1);
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM outbox`)).rows[0].n).toBeGreaterThanOrEqual(1);
  });

  it("runs an admin status change and note as that role and appends audit events", async () => {
    const roleDb = drizzle(rolePool, { schema });
    const staffId = await insertStaff(database.pool);
    const row = await insertLead(database.pool);
    const before = (await database.pool.query(`SELECT count(*)::int AS n FROM audit_event`)).rows[0].n;
    await updateLead(roleDb, { userId: staffId }, row.id, { expectedVersion: 1, state: "CONTACTED" });
    await addNote(roleDb, { userId: staffId }, row.id, { body: "SYNTHETIC follow-up" });
    expect((await database.pool.query(`SELECT state FROM lead WHERE id = $1`, [row.id])).rows[0].state).toBe("CONTACTED");
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM lead_note WHERE lead_id = $1`, [row.id])).rows[0].n).toBe(1);
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM audit_event`)).rows[0].n).toBeGreaterThan(before);
  });

  it("runs hold, expiry, release, hold again and confirm as that role: every new B4 write path needs no extra privilege", async () => {
    const { publicSettings } = schema;
    const { createEligiblePlacement } = await import("./helpers/commercial");
    const quotes = await import("../../src/modules/quotes/service");
    const reservations = await import("../../src/modules/reservations/service");
    const roleDb = drizzle(rolePool, { schema }) as never;
    const staffId = await insertStaff(database.pool);
    await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
    const orgId = (await database.pool.query<{ id: string }>(`INSERT INTO organization (display_name) VALUES ('SYNTHETIC org') RETURNING id`)).rows[0]!.id;
    const now = new Date("2030-06-01T12:00:00Z");
    const placement = await createEligiblePlacement(database, staffId, "WALL", { now, photoExists: async () => true }, 901);
    const c = { userId: staffId };
    const draft = await quotes.createQuote(roleDb, c, { organizationId: orgId, validUntil: "2030-07-01T00:00:00Z", holdDurationHours: 1, lines: [{ placementId: placement.placementId, format: "WALL", startDate: "2031-01-01", endDate: "2031-01-08", quantity: 1, unitRatePesewas: 1, mediaPesewas: 1, productionPesewas: 0, discountPesewas: 0, taxPesewas: 0 }] }, undefined, { now });
    const sent = await quotes.sendQuote(roleDb, c, draft.quote.id, { expectedVersion: draft.quote.version }, undefined, { now });
    const held = await reservations.holdQuote(roleDb, c, sent.quote.id, { expectedVersion: sent.quote.version }, { idempotencyKey: "role-key-12345" }, { now });
    const swept = await reservations.expireDueHoldsAction(roleDb, c, {}, undefined, { now: new Date(now.getTime() + 2 * 3_600_000) });
    expect(swept.expiredHolds).toBe(1);
    const again = await reservations.holdQuote(roleDb, c, sent.quote.id, { expectedVersion: held.data.quote.version }, {}, { now: new Date(now.getTime() + 3 * 3_600_000) });
    const released = await reservations.releaseQuoteHold(roleDb, c, sent.quote.id, { expectedVersion: again.data.quote.version }, {}, { now });
    const third = await reservations.holdQuote(roleDb, c, sent.quote.id, { expectedVersion: released.data.quote.version }, {}, { now });
    const done = await reservations.confirmQuote(roleDb, c, sent.quote.id, { expectedVersion: third.data.quote.version, termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF", acceptanceReceivedAt: new Date(now.getTime() + 60_000).toISOString() }, {}, { now: new Date(now.getTime() + 120_000) });
    expect(done.data.booking.status).toBe("CONFIRMED");
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM reservation WHERE state = 'COMMITTED'`)).rows[0].n).toBeGreaterThanOrEqual(1);
    // The role still cannot delete a booking or loosen an immutable row.
    expect(await sqlState(rolePool.query(`DELETE FROM booking WHERE id = $1`, [done.data.booking.id]))).toBe(INTEGRITY);
  });
});
