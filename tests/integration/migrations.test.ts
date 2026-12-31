import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/db/migrate";
import { EXPECTED_TRIGGERS, migrationsPrefix } from "../../src/db/rehearsal";
import { createEmptyDatabase, type TestDatabase } from "./helpers/database";

const RELEASE_A_TABLES = [
  "account",
  "audit_event",
  "idempotency",
  "lead",
  "lead_note",
  "outbox",
  "placement",
  "public_settings",
  "rate_limit_window",
  "readiness_record",
  "session",
  "site",
  "staff",
  "user",
  "verification",
];

const RELEASE_B_TABLES = [
  "booking", "booking_activation", "booking_cancellation", "booking_gate_record", "booking_line", "booking_schedule", "creative_version", "delivery_coverage", "delivery_creative_map", "delivery_device_map", "delivery_event", "evidence", "file_asset", "host_agreement", "incident", "ingestion_batch", "inventory_unit",
  "invitation", "invoice", "membership", "organization", "payment_adjustment", "payment_record", "quote", "quote_line", "report", "reservation",
  "settlement", "settlement_payout",
];

describe("migrations from an empty database", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createEmptyDatabase();
    const before = await database.pool.query(`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`);
    expect(before.rows[0].n).toBe(0);
    await runMigrations(database.url);
  });

  afterAll(async () => {
    await database.drop();
  });

  it("creates exactly the Release A and Release B tables (plus the migrator bookkeeping)", async () => {
    const result = await database.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(result.rows.map((r) => r.table_name)).toEqual([...RELEASE_A_TABLES, ...RELEASE_B_TABLES].sort());
  });

  it("creates the reservation exclusion constraint and btree_gist", async () => {
    const exclusion = await database.pool.query<{ conname: string }>(`SELECT conname FROM pg_constraint WHERE contype = 'x'`);
    expect(exclusion.rows.map((r) => r.conname)).toEqual(["reservation_active_exclusion"]);
    const ext = await database.pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'`);
    expect(ext.rowCount).toBe(1);
  });

  it("the v0.11.0 migration set (0000+0001) alone creates only the Release A tables and no exclusion constraint", async () => {
    const prefix = migrationsPrefix(2);
    const scratch = await createEmptyDatabase();
    try {
      await runMigrations(scratch.url, prefix.folder);
      const tables = await scratch.pool.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`);
      expect(tables.rows.map((r) => r.table_name)).toEqual(RELEASE_A_TABLES);
      expect((await scratch.pool.query(`SELECT 1 FROM pg_constraint WHERE contype = 'x'`)).rowCount).toBe(0);
    } finally {
      prefix.cleanup();
      await scratch.drop();
    }
  });

  it("is re-runnable as a no-op", async () => {
    const count = async () => (await database.pool.query(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)).rows[0].n as number;
    const before = await count();
    await runMigrations(database.url);
    expect(await count()).toBe(before);
    expect(before).toBe(13);
  });

  it("installs the append-only and immutability triggers", async () => {
    const result = await database.pool.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`,
    );
    expect(result.rows.map((r) => r.tgname)).toEqual(EXPECTED_TRIGGERS);
  });

  it("uses UUID defaults for domain tables and text ids for auth tables", async () => {
    const result = await database.pool.query<{ table_name: string; data_type: string }>(
      `SELECT table_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'id'`,
    );
    const types = Object.fromEntries(result.rows.map((r) => [r.table_name, r.data_type]));
    for (const t of ["lead", "lead_note", "site", "placement", "readiness_record", "outbox", "idempotency", "rate_limit_window", "audit_event"]) {
      expect(types[t]).toBe("uuid");
    }
    for (const t of ["user", "session", "account", "verification"]) expect(types[t]).toBe("text");
  });
});
