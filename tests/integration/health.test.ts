import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "../../src/db/client";
import { GET } from "../../src/app/api/health/route";
import pkg from "../../package.json";
import { Pool } from "pg";
import { adminUrl, createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { configureAppEnv, SECRET } from "./helpers/admin";

let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await closeDb();
  await database.drop();
});

describe("GET /api/health", () => {
  it("returns the minimal ok payload with no-store and noindex", async () => {
    configureAppEnv(database);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    const body = await response.json();
    expect(body).toEqual({ status: "ok", version: pkg.version, appEnv: "test", db: true });
    const text = JSON.stringify(body);
    expect(text).not.toContain(SECRET);
    expect(text).not.toMatch(/postgres|password|stack/i);
  });

  it("returns 503 degraded with no error detail when the database is unreachable", async () => {
    // The app pool is already bound to this database; dropping it with FORCE makes the ping fail.
    const admin = new Pool({ connectionString: adminUrl(), max: 1 });
    try {
      await admin.query(`DROP DATABASE ${database.name} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toEqual({ status: "degraded", version: pkg.version, appEnv: "test", db: false });
    expect(JSON.stringify(body)).not.toMatch(/ECONNREFUSED|does not exist|keryx_test/);
  });
});
