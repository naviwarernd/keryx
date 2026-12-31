import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv } from "./helpers/admin";
import * as cron from "../../src/app/api/cron/expire-holds/route";

// Separate file: getEnv() caches per process, so "CRON_SECRET unset" needs its own process environment.
let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  delete process.env.CRON_SECRET;
  process.env.ENABLE_PILOT_PORTAL = "true";
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});

describe("GET /api/cron/expire-holds without CRON_SECRET", () => {
  it("is 404 even with a bearer token and the flag on, and touches nothing", async () => {
    const before = (await database.pool.query(`SELECT count(*)::int n FROM audit_event`)).rows[0].n;
    for (const auth of [undefined, "Bearer " + "c".repeat(40)]) {
      const r = await cron.GET(new Request("http://localhost:3000/api/cron/expire-holds", { headers: auth ? { authorization: auth } : {} }));
      expect(r.status).toBe(404);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect((await database.pool.query(`SELECT count(*)::int n FROM audit_event`)).rows[0].n).toBe(before);
  });
});
