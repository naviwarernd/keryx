import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { call, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as exportRoute from "../../src/app/api/v1/admin/leads/export/route";
import * as settingsRoute from "../../src/app/api/v1/admin/settings/route";
import { ADMIN_EXPORT_LIMIT, ADMIN_MUTATION_LIMIT, checkAdminRateLimit } from "../../src/modules/admin/rate-limit";

let database: TestDatabase;
let alice: TestStaff;
let bob: TestStaff;
const RATE_SECRET = "r".repeat(40);

beforeAll(async () => {
  database = await createMigratedDatabase();
  process.env.RATE_LIMIT_HMAC_SECRET = RATE_SECRET;
  configureAppEnv(database);
  alice = await makeStaff(database);
  bob = await makeStaff(database);
});
afterAll(async () => {
  delete process.env.RATE_LIMIT_HMAC_SECRET;
  await closeAppDb();
  await database.drop();
});

const exportAs = (s: TestStaff) => call(exportRoute.GET, "GET", "/api/v1/admin/leads/export", { cookie: s.cookie });

describe("admin export rate limit", () => {
  it("returns 429 with Retry-After and the error envelope after the per-user limit, without affecting another user", async () => {
    for (let i = 0; i < ADMIN_EXPORT_LIMIT.max; i++) expect((await exportAs(alice)).status).toBe(200);
    const limited = await exportAs(alice);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("private, no-store");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const body = (await limited.json()) as { error: { code: string }; requestId: string };
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.requestId).toMatch(/^req_/);
    expect((await exportAs(bob)).status).toBe(200);
  });

  it("stores only an HMAC of the staff id", async () => {
    const rows = (await database.pool.query<{ key_hmac: string; purpose: string }>(`SELECT key_hmac, purpose FROM rate_limit_window WHERE purpose = 'admin_export'`)).rows;
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(row.key_hmac).toMatch(/^[0-9a-f]{64}$/);
      expect([alice.id, bob.id]).not.toContain(row.key_hmac);
    }
  });

  it("does not limit unauthenticated callers by staff key (they get 401 first)", async () => {
    expect((await call(exportRoute.GET, "GET", "/api/v1/admin/leads/export")).status).toBe(401);
  });
});

describe("admin mutation rate limit", () => {
  const now = new Date("2030-01-01T00:00:10Z");
  const rule = { ...ADMIN_MUTATION_LIMIT, max: 3 };

  it("counts per user and purpose, and reports the seconds left in the window", async () => {
    const check = (id: string) => checkAdminRateLimit(database.db, { secret: RATE_SECRET, staffUserId: id, rule, now });
    for (let i = 0; i < 3; i++) expect(await check("user-a")).toEqual({ limited: false });
    expect(await check("user-a")).toEqual({ limited: true, retryAfterSeconds: 50 });
    expect(await check("user-b")).toEqual({ limited: false });
    const later = new Date(now.getTime() + 60_000);
    expect(await checkAdminRateLimit(database.db, { secret: RATE_SECRET, staffUserId: "user-a", rule, now: later })).toEqual({ limited: false });
  });

  it("is skipped when no secret is configured", async () => {
    for (let i = 0; i < 5; i++) expect(await checkAdminRateLimit(database.db, { secret: undefined, staffUserId: "u", rule: { ...rule, max: 1 }, now })).toEqual({ limited: false });
  });

  it("applies to real mutation routes and still allows normal requests under the limit", async () => {
    const countRows = async () => (await database.pool.query(`SELECT count(*)::int AS n FROM rate_limit_window WHERE purpose = 'admin_mutation'`)).rows[0].n as number;
    const before = await countRows();
    const response = await call(settingsRoute.PATCH, "PATCH", "/api/v1/admin/settings", { cookie: bob.cookie, body: {} });
    expect(response.status).not.toBe(429);
    expect(await countRows()).toBe(before + 1);
  });
});
