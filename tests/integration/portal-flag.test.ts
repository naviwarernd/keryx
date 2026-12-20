import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as orgsRoute from "../../src/app/api/v1/admin/organizations/route";
import * as orgRoute from "../../src/app/api/v1/admin/organizations/[id]/route";
import * as inviteRoute from "../../src/app/api/v1/admin/organizations/[id]/invite/route";
import * as revokeInvRoute from "../../src/app/api/v1/admin/organizations/[id]/invitations/[invId]/revoke/route";
import * as revokeMemberRoute from "../../src/app/api/v1/admin/organizations/[id]/members/[userId]/revoke/route";
import * as acceptRoute from "../../src/app/api/v1/portal/invitations/accept/route";

let database: TestDatabase;
let admin: TestStaff;
let user: TestStaff;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  admin = await makeStaff(database);
  user = await makeStaff(database, { asStaff: false });
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  delete process.env.RATE_LIMIT_HMAC_SECRET;
  await closeAppDb();
  await database.drop();
});

const ID = "00000000-0000-4000-8000-000000000000";
const sideEffectTables = ["organization", "invitation", "membership", "audit_event", "rate_limit_window"];
const snapshot = async () => Object.fromEntries(await Promise.all(sideEffectTables.map(async (t) => [t, (await database.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));

async function hitEverything(): Promise<Response[]> {
  const staff = { cookie: admin.cookie };
  return [
    await callRoute(orgsRoute.GET, "GET", "/x", staff),
    await callRoute(orgsRoute.POST, "POST", "/x", { ...staff, body: { displayName: "SYNTHETIC Off" } }),
    await callRoute(orgRoute.GET, "GET", "/x", staff, { id: ID }),
    await callRoute(inviteRoute.POST, "POST", "/x", { ...staff, body: { email: "a@example.test", role: "ADVERTISER_VIEWER" } }, { id: ID }),
    await callRoute(revokeInvRoute.POST, "POST", "/x", { ...staff, body: {} }, { id: ID, invId: ID }),
    await callRoute(revokeMemberRoute.POST, "POST", "/x", { ...staff, body: { expectedVersion: 1 } }, { id: ID, userId: "u" }),
    await callRoute(acceptRoute.POST, "POST", "/x", { cookie: user.cookie, body: { token: "A".repeat(43) } }),
    await callRoute(acceptRoute.POST, "POST", "/x", { body: { token: "A".repeat(43) } }),
  ];
}

describe("ENABLE_PILOT_PORTAL gate", () => {
  for (const [name, value, appEnv] of [
    ["unset", undefined, "test"],
    ["false", "false", "test"],
    ["TRUE (not the literal)", "TRUE", "test"],
    ["true in production (fails closed)", "true", "production"],
  ] as const) {
    it(`denies every portal and invitation route with no side effects when ${name}`, async () => {
      const previousEnv = process.env.APP_ENV;
      if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
      else process.env.ENABLE_PILOT_PORTAL = value;
      process.env.APP_ENV = appEnv;
      try {
        const before = await snapshot();
        for (const r of await hitEverything()) {
          expect(r.status).toBe(404);
          expect(r.headers.get("cache-control")).toBe("private, no-store");
          expect(((await r.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
        }
        expect(await snapshot()).toEqual(before);
      } finally {
        process.env.APP_ENV = previousEnv;
      }
    });
  }

  it("works when the flag is on in the test environment", async () => {
    process.env.ENABLE_PILOT_PORTAL = "true";
    const r = await callRoute(orgsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { displayName: "SYNTHETIC On" } });
    expect(r.status).toBe(201);
  });
});
