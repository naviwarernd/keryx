import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff } from "./helpers/admin";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as acceptRoute from "../../src/app/api/v1/portal/invitations/accept/route";
import { PORTAL_ACCEPT_LIMIT } from "../../src/modules/organizations/http";

let database: TestDatabase;

beforeAll(async () => {
  database = await createMigratedDatabase();
  // Set before the first getEnv() call: the environment is parsed once and cached.
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  process.env.ENABLE_PILOT_PORTAL = "true";
  configureAppEnv(database);
});
afterAll(async () => {
  delete process.env.RATE_LIMIT_HMAC_SECRET;
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});

const accept = (cookie: string) => callRoute(acceptRoute.POST, "POST", "/api/v1/portal/invitations/accept", { cookie, body: { token: "A".repeat(43) } });

describe("invitation acceptance rate limit", () => {
  it("returns 429 with Retry-After after the per-user limit, without affecting another user, and stores only an HMAC", async () => {
    const first = await makeStaff(database, { asStaff: false });
    const second = await makeStaff(database, { asStaff: false });
    for (let i = 0; i < PORTAL_ACCEPT_LIMIT.max; i++) expect((await accept(first.cookie)).status).toBe(404);
    const limited = await accept(first.cookie);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("private, no-store");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await accept(second.cookie)).status).toBe(404);
    const rows = (await database.pool.query<{ key_hmac: string }>(`SELECT key_hmac FROM rate_limit_window WHERE purpose='portal_accept'`)).rows;
    expect(rows.length).toBe(2);
    for (const row of rows) {
      expect(row.key_hmac).toMatch(/^[0-9a-f]{64}$/);
      expect([first.id, second.id]).not.toContain(row.key_hmac);
    }
  });
});
