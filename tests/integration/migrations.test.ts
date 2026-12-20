import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/db/migrate";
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
  "organization", "membership", "invitation", "inventory_unit", "quote", "quote_line", "booking", "booking_line",
  "reservation", "creative_version", "file_asset", "invoice", "payment_record", "delivery_event", "evidence",
  "incident", "report", "settlement",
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

  it("creates exactly the Release A tables (plus the migrator bookkeeping)", async () => {
    const result = await database.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(result.rows.map((r) => r.table_name)).toEqual(RELEASE_A_TABLES);
  });

  it("creates no Release B tables and no reservation exclusion constraint", async () => {
    const tables = await database.pool.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
    const names = tables.rows.map((r) => r.table_name);
    for (const b of RELEASE_B_TABLES) expect(names).not.toContain(b);
    const exclusion = await database.pool.query(`SELECT 1 FROM pg_constraint WHERE contype = 'x'`);
    expect(exclusion.rowCount).toBe(0);
  });

  it("is re-runnable as a no-op", async () => {
    const count = async () => (await database.pool.query(`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)).rows[0].n as number;
    const before = await count();
    await runMigrations(database.url);
    expect(await count()).toBe(before);
    expect(before).toBeGreaterThanOrEqual(2);
  });

  it("installs the append-only and immutability triggers", async () => {
    const result = await database.pool.query<{ tgname: string }>(
      `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`,
    );
    expect(result.rows.map((r) => r.tgname)).toEqual([
      "audit_event_append_only",
      "audit_event_no_truncate",
      "lead_immutable_fields",
      "lead_note_append_only",
      "lead_note_no_truncate",
    ]);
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
