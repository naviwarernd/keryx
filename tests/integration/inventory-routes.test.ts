import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { insertRow } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
// Counts staff lookups: with the flag off a page or action must stop before it asks who the staff member is.
const staffLookups = vi.fn(async () => ({ userId: "none" }));
vi.mock("../../src/app/admin/staff", () => ({ requirePageStaff: () => staffLookups() }));

import * as inventoryRoute from "../../src/app/api/v1/admin/inventory/route";
import * as unitsRoute from "../../src/app/api/v1/admin/placements/[id]/units/route";
import * as unitRoute from "../../src/app/api/v1/admin/units/[id]/route";
import * as inventoryActions from "../../src/app/admin/inventory/actions";
import * as orgActions from "../../src/app/admin/organizations/actions";
import InventoryPage from "../../src/app/admin/inventory/page";
import InventoryCapacityPage from "../../src/app/admin/inventory/[placementId]/page";
import OrganizationsPage from "../../src/app/admin/organizations/page";
import OrganizationDetailPage from "../../src/app/admin/organizations/[id]/page";

let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let member: TestStaff;
let inactive: TestStaff;
let revoked: TestStaff;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  member = await makeStaff(database, { asStaff: false });
  const org = await insertRow(database.pool, "organization", { display_name: "SYNTHETIC member org" });
  await insertRow(database.pool, "membership", { organization_id: org, user_id: member.id, role: "ADVERTISER_ADMIN", status: "ACTIVE" });
  inactive = await makeStaff(database, { active: false });
  revoked = await makeStaff(database);
  await deactivate(database, revoked.id);
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  delete process.env.RATE_LIMIT_HMAC_SECRET;
  await closeAppDb();
  await database.drop();
});

const ID = randomUUID();
const tables = ["organization", "invitation", "membership", "audit_event", "rate_limit_window", "inventory_unit", "placement", "site"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await database.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const setFlag = (value: string | undefined, appEnv = "test") => {
  if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
  else process.env.ENABLE_PILOT_PORTAL = value;
  process.env.APP_ENV = appEnv;
};

async function hitInventoryRoutes(cookie: string | undefined): Promise<Response[]> {
  const o = cookie ? { cookie } : {};
  return [
    await callRoute(inventoryRoute.GET, "GET", "/x", o),
    await callRoute(inventoryRoute.GET, "GET", `/x?placementId=${ID}`, o),
    await callRoute(unitsRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, activeFrom: null, activeLastDay: null } }, { id: ID }),
    await callRoute(unitRoute.PATCH, "PATCH", "/x", { ...o, body: { expectedVersion: 1, operationalState: "PAUSED" } }, { id: ID }),
  ];
}

describe("flag off: inventory and organizations are plain 404s with no side effects", () => {
  for (const [name, value, appEnv] of [
    ["unset", undefined, "test"],
    ["false", "false", "test"],
    ["TRUE (not the literal)", "TRUE", "test"],
    ["true in production (fails closed)", "true", "production"],
  ] as const) {
    it(`routes, pages and actions 404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      const previousEnv = process.env.APP_ENV;
      setFlag(value, appEnv);
      try {
        const before = await snapshot();
        staffLookups.mockClear();
        for (const r of await hitInventoryRoutes(admin.cookie)) {
          expect(r.status).toBe(404);
          expect(r.headers.get("cache-control")).toBe("private, no-store");
          expect(((await r.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
        }
        const notFound = (run: () => unknown) => expect(Promise.resolve().then(run)).rejects.toThrow("NEXT_NOT_FOUND");
        await notFound(() => InventoryPage());
        await notFound(() => InventoryCapacityPage({ params: Promise.resolve({ placementId: ID }), searchParams: Promise.resolve({}) }));
        await notFound(() => OrganizationsPage({ searchParams: Promise.resolve({}) }));
        await notFound(() => OrganizationDetailPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve({}) }));
        await notFound(() => inventoryActions.setCapacityAction(form({ placementId: ID, expectedVersion: "1", paidCount: "2", hostCount: "0", activeFromOpen: "on", activeLastDayOpen: "on" })));
        await notFound(() => inventoryActions.updateUnitAction(form({ placementId: ID, unitId: ID, expectedVersion: "1", operationalState: "PAUSED" })));
        await notFound(() => orgActions.createOrganizationAction(form({ displayName: "SYNTHETIC Off" })));
        await notFound(() => orgActions.revokeInvitationAction(form({ organizationId: ID, invitationId: ID })));
        await notFound(() => orgActions.revokeMemberAction(form({ organizationId: ID, userId: "u", expectedVersion: "1" })));
        expect(staffLookups).not.toHaveBeenCalled();
        expect(await snapshot()).toEqual(before);
      } finally {
        process.env.APP_ENV = previousEnv;
        delete process.env.ENABLE_PILOT_PORTAL;
      }
    });
  }
});

describe("flag on: authorization on the inventory API", () => {
  beforeAll(() => setFlag("true"));

  it("rejects anonymous callers with 401", async () => {
    for (const r of await hitInventoryRoutes(undefined)) {
      expect(r.status).toBe(401);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  for (const [name, who] of [
    ["a signed-in user who is not staff", () => nonStaff],
    ["an organization member who is not staff", () => member],
    ["inactive staff", () => inactive],
    ["revoked staff", () => revoked],
  ] as const) {
    it(`rejects ${name} with 403 and changes nothing`, async () => {
      const before = await snapshot();
      for (const r of await hitInventoryRoutes(who().cookie)) {
        expect(r.status).toBe(403);
        expect(r.headers.get("cache-control")).toBe("private, no-store");
      }
      expect(await snapshot()).toEqual(before);
    });
  }

  it("refuses a foreign origin on mutations before any work", async () => {
    const before = await snapshot();
    const r = await callRoute(unitsRoute.POST, "POST", "/x", { cookie: admin.cookie, origin: "https://evil.example", body: { expectedVersion: 1, activeFrom: null, activeLastDay: null } }, { id: ID });
    expect(r.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });

  it("answers staff with private, no-store JSON and typed errors", async () => {
    const list = await callRoute(inventoryRoute.GET, "GET", "/x", { cookie: admin.cookie });
    expect(list.status).toBe(200);
    expect(list.headers.get("cache-control")).toBe("private, no-store");
    expect(((await list.json()) as { data: { items: unknown[] } }).data.items).toEqual([]);
    const missing = await callRoute(inventoryRoute.GET, "GET", `/x?placementId=${ID}`, { cookie: admin.cookie });
    expect(missing.status).toBe(404);
    const bad = await callRoute(unitsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1 } }, { id: ID });
    expect(bad.status).toBe(404);
    const malformed = await callRoute(unitRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, rawBody: "{" }, { id: ID });
    expect(malformed.status).toBe(400);
  });
});
