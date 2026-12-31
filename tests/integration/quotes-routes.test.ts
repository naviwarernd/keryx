import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { insertPlacement, insertSite } from "./helpers/fixtures";
import { insertOrganization, insertRow } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as availabilityRoute from "../../src/app/api/v1/admin/availability/route";
import * as quotesRoute from "../../src/app/api/v1/admin/quotes/route";
import * as quoteRoute from "../../src/app/api/v1/admin/quotes/[id]/route";
import * as amendRoute from "../../src/app/api/v1/admin/quotes/[id]/amend/route";
import * as linkRoute from "../../src/app/api/v1/admin/quotes/[id]/link/route";
import * as sendRoute from "../../src/app/api/v1/admin/quotes/[id]/send/route";

let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let member: TestStaff;
let inactive: TestStaff;
let revoked: TestStaff;
let orgId: string;
let placementId: string;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  member = await makeStaff(database, { asStaff: false });
  orgId = await insertOrganization(database.pool, { display_name: "SYNTHETIC route org" });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: member.id, role: "ADVERTISER_ADMIN", status: "ACTIVE" });
  inactive = await makeStaff(database, { active: false });
  revoked = await makeStaff(database);
  await deactivate(database, revoked.id);
  placementId = await insertPlacement(database.pool, await insertSite(database.pool));
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});

const ID = randomUUID();
const tables = ["quote", "quote_line", "audit_event", "rate_limit_window", "reservation"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await database.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));
const setFlag = (value: string | undefined, appEnv = "test") => {
  if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
  else process.env.ENABLE_PILOT_PORTAL = value;
  process.env.APP_ENV = appEnv;
};
const line = { placementId: null, scopeNote: "SYNTHETIC prospect", format: "WALL", startDate: "2031-01-01", endDate: "2031-01-08", quantity: 1, unitRatePesewas: "100", mediaPesewas: "100", productionPesewas: 0, discountPesewas: 0, taxPesewas: 0 };

async function hitAll(cookie: string | undefined): Promise<Response[]> {
  const o = cookie ? { cookie } : {};
  const p = { id: ID };
  return [
    await callRoute(quotesRoute.GET, "GET", "/x", o),
    await callRoute(quotesRoute.POST, "POST", "/x", { ...o, body: { organizationId: orgId } }),
    await callRoute(quoteRoute.GET, "GET", "/x", o, p),
    await callRoute(quoteRoute.PATCH, "PATCH", "/x", { ...o, body: { expectedVersion: 1, holdDurationHours: 5 } }, p),
    await callRoute(quoteRoute.PATCH, "PATCH", "/x", { ...o, body: { expectedVersion: 1, status: "WITHDRAWN", reason: "x" } }, p),
    await callRoute(sendRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1 } }, p),
    await callRoute(amendRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1 } }, p),
    await callRoute(linkRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, leadId: null } }, p),
    await callRoute(availabilityRoute.GET, "GET", `/x?placementId=${placementId}&startDate=2031-01-01&endDate=2031-01-02`, o),
  ];
}

describe("flag off: quote and availability routes are plain 404s with no side effects", () => {
  for (const [name, value, appEnv] of [
    ["unset", undefined, "test"],
    ["false", "false", "test"],
    ["TRUE (not the literal)", "TRUE", "test"],
    ["true in production (fails closed)", "true", "production"],
  ] as const) {
    it(`404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      const previousEnv = process.env.APP_ENV;
      setFlag(value, appEnv);
      try {
        const before = await snapshot();
        for (const cookie of [admin.cookie, undefined]) {
          for (const r of await hitAll(cookie)) {
            expect(r.status).toBe(404);
            expect(r.headers.get("cache-control")).toBe("private, no-store");
            expect(((await r.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
          }
        }
        expect(await snapshot()).toEqual(before);
      } finally {
        process.env.APP_ENV = previousEnv;
        delete process.env.ENABLE_PILOT_PORTAL;
      }
    });
  }
});

describe("flag on: authorization", () => {
  beforeAll(() => setFlag("true"));

  it("rejects anonymous callers with 401", async () => {
    for (const r of await hitAll(undefined)) {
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
      for (const r of await hitAll(who().cookie)) expect(r.status).toBe(403);
      expect(await snapshot()).toEqual(before);
    });
  }

  it("refuses a foreign origin on every mutation before any work", async () => {
    const before = await snapshot();
    const p = { id: ID };
    const o = { cookie: admin.cookie, origin: "https://evil.example" };
    const responses = [
      await callRoute(quotesRoute.POST, "POST", "/x", { ...o, body: { organizationId: orgId } }),
      await callRoute(quoteRoute.PATCH, "PATCH", "/x", { ...o, body: { expectedVersion: 1, holdDurationHours: 5 } }, p),
      await callRoute(sendRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1 } }, p),
      await callRoute(amendRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1 } }, p),
      await callRoute(linkRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, leadId: null } }, p),
    ];
    for (const r of responses) expect(r.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });
});

describe("flag on: staff workflow over HTTP", () => {
  beforeAll(() => setFlag("true"));
  const json = async (r: Response) => (await r.json()) as { data?: any; // eslint-disable-line @typescript-eslint/no-explicit-any
     error?: { code: string; fields?: Record<string, string> }; requestId: string };

  it("creates, edits, sends and amends a quote; money is a string; conditional is labelled; responses are private", async () => {
    const created = await callRoute(quotesRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { organizationId: orgId, validUntil: "2099-01-01T00:00:00Z", lines: [line] } });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("private, no-store");
    const c = (await json(created)).data;
    expect(c.quote).toMatchObject({ status: "DRAFT", conditional: true, conditionalLabel: "subject to approvals and site availability", totalPesewas: "100", currency: "GHS" });
    const id = c.quote.id as string;

    const list = await json(await callRoute(quotesRoute.GET, "GET", "/x?status=DRAFT&limit=5", { cookie: admin.cookie }));
    expect(list.data.items.some((i: { id: string }) => i.id === id)).toBe(true);
    expect((await callRoute(quotesRoute.GET, "GET", "/x?limit=9999", { cookie: admin.cookie })).status).toBe(422);
    expect((await callRoute(quotesRoute.GET, "GET", "/x?bogus=1", { cookie: admin.cookie })).status).toBe(422);

    const patched = await json(await callRoute(quoteRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, body: { expectedVersion: c.quote.version, holdDurationHours: 24 } }, { id }));
    expect(patched.data.quote.holdDurationHours).toBe(24);
    const stale = await callRoute(quoteRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, body: { expectedVersion: c.quote.version, holdDurationHours: 12 } }, { id });
    expect(stale.status).toBe(409);
    expect((await json(stale)).error?.code).toBe("VERSION_CONFLICT");
    expect((await callRoute(quoteRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, rawBody: "{" }, { id })).status).toBe(400);
    const unknownKey = await callRoute(quoteRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, body: { expectedVersion: patched.data.quote.version, total_pesewas: 1 } }, { id });
    expect(unknownKey.status).toBe(422);

    const sent = await json(await callRoute(sendRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: patched.data.quote.version } }, { id }));
    expect(sent.data.quote.status).toBe("SENT");
    expect((await callRoute(sendRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: sent.data.quote.version } }, { id })).status).toBe(422);

    const amended = await json(await callRoute(amendRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: sent.data.quote.version } }, { id }));
    expect(amended.data.quote).toMatchObject({ revision: 2, status: "DRAFT", supersedesQuoteId: id });
    const old = await json(await callRoute(quoteRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id }));
    expect(old.data.quote.status).toBe("WITHDRAWN");

    const closed = await json(await callRoute(quoteRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, body: { expectedVersion: amended.data.quote.version, status: "WITHDRAWN", reason: "SYNTHETIC" } }, { id: amended.data.quote.id }));
    expect(closed.data.quote.status).toBe("WITHDRAWN");
  });

  it("links a lead through the link route and returns 404 for unknown or malformed ids", async () => {
    const created = (await json(await callRoute(quotesRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { organizationId: orgId } }))).data;
    const bad = await callRoute(linkRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1, leadId: randomUUID() } }, { id: created.quote.id });
    expect(bad.status).toBe(422);
    expect((await json(bad)).error?.fields).toHaveProperty("leadId");
    for (const id of [randomUUID(), "not-a-uuid"]) {
      const r = await callRoute(quoteRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id });
      expect(r.status).toBe(404);
      expect((await json(r)).error?.code).toBe("NOT_FOUND");
    }
  });

  it("serves indicative availability and validates its query", async () => {
    const ok = await callRoute(availabilityRoute.GET, "GET", `/x?placementId=${placementId}&startDate=2031-01-01&endDate=2031-01-08`, { cookie: admin.cookie });
    expect(ok.status).toBe(200);
    expect((await json(ok)).data).toMatchObject({ indicative: true, placementId, eligible: false, availableUnits: 0 });
    for (const qs of ["", `?placementId=${placementId}`, `?placementId=${placementId}&startDate=2031-01-08&endDate=2031-01-01`, `?placementId=${placementId}&startDate=2031-01-01&endDate=2040-01-01`]) {
      expect((await callRoute(availabilityRoute.GET, "GET", `/x${qs}`, { cookie: admin.cookie })).status).toBe(422);
    }
    expect((await callRoute(availabilityRoute.GET, "GET", `/x?placementId=${ID}&startDate=2031-01-01&endDate=2031-01-08`, { cookie: admin.cookie })).status).toBe(404);
  });
});
