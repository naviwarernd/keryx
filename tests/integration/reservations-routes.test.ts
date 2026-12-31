import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { publicSettings } from "../../src/db/schema";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { createEligiblePlacement } from "./helpers/commercial";
import { insertOrganization, insertRow } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as cron from "../../src/app/api/cron/expire-holds/route";
import * as quotesRoute from "../../src/app/api/v1/admin/quotes/route";
import * as quoteRoute from "../../src/app/api/v1/admin/quotes/[id]/route";
import * as sendRoute from "../../src/app/api/v1/admin/quotes/[id]/send/route";
import * as holdRoute from "../../src/app/api/v1/admin/quotes/[id]/hold/route";
import * as releaseRoute from "../../src/app/api/v1/admin/quotes/[id]/release/route";
import * as confirmRoute from "../../src/app/api/v1/admin/quotes/[id]/confirm/route";
import * as expireRoute from "../../src/app/api/v1/admin/quotes/expire-due/route";

let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let member: TestStaff;
let inactive: TestStaff;
let revoked: TestStaff;
let orgId: string;
let placementId: string;
const SECRET = "c".repeat(40);
const ID = randomUUID();
const deps = () => ({ now: new Date(), photoExists: async () => true });
type Json = { data?: any; error?: { code: string; fields?: Record<string, string> }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  // getEnv() parses process.env once per process, so the cron secret is set before the first request.
  process.env.CRON_SECRET = SECRET;
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  member = await makeStaff(database, { asStaff: false });
  inactive = await makeStaff(database, { active: false });
  revoked = await makeStaff(database);
  await deactivate(database, revoked.id);
  orgId = await insertOrganization(database.pool, { display_name: "SYNTHETIC route org" });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: member.id, role: "ADVERTISER_ADMIN", status: "ACTIVE" });
  placementId = (await createEligiblePlacement(database, admin.id, "WALL", deps(), 1)).placementId;
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  delete process.env.CRON_SECRET;
  await closeAppDb();
  await database.drop();
});
beforeEach(() => {
  process.env.APP_ENV = "test";
});

const setFlag = (value: string | undefined) => {
  if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
  else process.env.ENABLE_PILOT_PORTAL = value;
};
const tables = ["quote", "reservation", "booking", "booking_line", "audit_event", "idempotency", "rate_limit_window", "invoice"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await database.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));
const PROOF = { termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF-1" };

async function hitAll(cookie: string | undefined, origin?: string | null): Promise<Response[]> {
  const o = { ...(cookie ? { cookie } : {}), ...(origin !== undefined ? { origin } : {}) };
  const p = { id: ID };
  const body = { expectedVersion: 1 };
  return [
    await callRoute(holdRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(releaseRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(confirmRoute.POST, "POST", "/x", { ...o, body: { ...body, ...PROOF, acceptanceReceivedAt: new Date().toISOString() } }, p),
    await callRoute(expireRoute.POST, "POST", "/x", { ...o, body: {} }),
  ];
}

describe("flag off: hold, release, confirm, expire-due and the cron route are plain 404s with no side effects", () => {
  for (const [name, value, appEnv] of [
    ["unset", undefined, "test"],
    ["false", "false", "test"],
    ["TRUE (not the literal)", "TRUE", "test"],
    ["true in production (fails closed)", "true", "production"],
  ] as const) {
    it(`404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      setFlag(value);
      process.env.APP_ENV = appEnv;
      const before = await snapshot();
      for (const cookie of [admin.cookie, undefined]) {
        for (const r of await hitAll(cookie)) {
          expect(r.status).toBe(404);
          expect(r.headers.get("cache-control")).toBe("private, no-store");
          expect((await json(r)).error?.code).toBe("NOT_FOUND");
        }
      }
      const c = await cron.GET(new Request("http://localhost:3000/api/cron/expire-holds", { headers: { authorization: `Bearer ${SECRET}` } }));
      expect(c.status).toBe(404);
      expect(await snapshot()).toEqual(before);
    });
  }
});

describe("flag on: authorization", () => {
  beforeAll(() => setFlag("true"));

  it("rejects anonymous callers with 401", async () => {
    for (const r of await hitAll(undefined)) expect(r.status).toBe(401);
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
    for (const r of await hitAll(admin.cookie, "https://evil.example")) expect(r.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });
  it("returns 404 for an unknown or malformed quote id without leaking anything", async () => {
    for (const id of [randomUUID(), "not-a-uuid"]) {
      for (const handler of [holdRoute.POST, releaseRoute.POST]) {
        const r = await callRoute(handler, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1 } }, { id });
        expect(r.status).toBe(404);
      }
    }
  });
});

describe("flag on: hold, conflict, release, confirm over HTTP", () => {
  beforeAll(() => setFlag("true"));

  async function sent(quantityStart = "2031-01-01", end = "2031-01-08") {
    const created = await json(
      await callRoute(quotesRoute.POST, "POST", "/x", {
        cookie: admin.cookie,
        body: {
          organizationId: orgId,
          validUntil: "2029-01-01T00:00:00Z".replace("2029", String(new Date().getUTCFullYear() + 1)),
          lines: [{ placementId, format: "WALL", startDate: quantityStart, endDate: end, quantity: 1, unitRatePesewas: "100", mediaPesewas: "100", productionPesewas: 0, discountPesewas: 0, taxPesewas: 0 }],
        },
      }),
    );
    expect(created.data?.quote, JSON.stringify(created)).toBeTruthy();
    const s = await json(await callRoute(sendRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: created.data.quote.version } }, { id: created.data.quote.id }));
    return s.data.quote as { id: string; version: number };
  }

  it("holds with an Idempotency-Key, replays it, reports a competing hold as 409 with an enquiry hint, releases and confirms once", async () => {
    const a = await sent();
    const b = await sent("2031-01-03", "2031-01-10");
    const key = `route-${randomUUID()}`;
    const first = await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: a.version }, headers: { "idempotency-key": key } }, { id: a.id });
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(first.headers.get("idempotent-replay")).toBeNull();
    const firstBody = await json(first);
    expect(firstBody.data.holds).toHaveLength(1);

    const rowsAfterFirst = (await snapshot()).reservation;
    const replay = await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: a.version }, headers: { "idempotency-key": key } }, { id: a.id });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(replay)).data).toEqual(firstBody.data);
    expect((await snapshot()).reservation).toBe(rowsAfterFirst);
    const reused = await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: a.version + 9 }, headers: { "idempotency-key": key } }, { id: a.id });
    expect(reused.status).toBe(409);
    expect((await json(reused)).error?.code).toBe("IDEMPOTENCY_CONFLICT");
    const badKey = await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: a.version }, headers: { "idempotency-key": "short" } }, { id: a.id });
    expect(badKey.status).toBe(422);

    const conflict = await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: b.version } }, { id: b.id });
    expect(conflict.status).toBe(409);
    const cb = await json(conflict);
    expect(cb.error?.code).toBe("AVAILABILITY_CONFLICT");
    expect(cb.error?.fields).toHaveProperty("alternateEnquiry");

    const bad = await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: b.version, extra: 1 } }, { id: b.id });
    expect(bad.status).toBe(422);
    expect((await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, rawBody: "{" }, { id: b.id })).status).toBe(400);

    const held = firstBody.data.quote;
    const rel = await json(await callRoute(releaseRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: held.version } }, { id: a.id }));
    expect(rel.data.holds).toHaveLength(0);
    const again = await json(await callRoute(holdRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: rel.data.quote.version } }, { id: a.id }));
    expect(again.data.holds).toHaveLength(1);

    const before = await snapshot();
    const accept = { ...PROOF, acceptanceReceivedAt: new Date().toISOString() };
    const confirm = () => callRoute(confirmRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: again.data.quote.version, ...accept } }, { id: a.id });
    const done = await json(await confirm());
    expect(done.data.booking).toMatchObject({ status: "CONFIRMED", quoteId: a.id });
    expect(done.data.quote.quote.status).toBe("ACCEPTED");
    const repeat = await json(await confirm());
    expect(repeat.data.booking.id).toBe(done.data.booking.id);
    const after = await snapshot();
    expect(after.booking).toBe(before.booking + 1);
    expect(after.invoice).toBe(before.invoice + 1);
    expect(repeat.data.invoice.id).toBe(done.data.invoice.id);

    const missing = await callRoute(confirmRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1 } }, { id: b.id });
    expect(missing.status).toBe(422);
    expect((await json(missing)).error?.fields).toHaveProperty("contractRef");
  });

  it("expire-due returns counts only and accepts an empty body", async () => {
    const r = await callRoute(expireRoute.POST, "POST", "/x", { cookie: admin.cookie });
    expect(r.status).toBe(200);
    const body = await json(r);
    expect(Object.keys(body.data).sort()).toEqual(["expiredHolds", "expiredQuotes", "releasedHolds"]);
    expect((await callRoute(expireRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { limit: 0 } })).status).toBe(422);
  });

  it("PATCH quote route is untouched by the new static segment", async () => {
    const r = await callRoute(quoteRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: randomUUID() });
    expect(r.status).toBe(404);
  });
});

describe("GET /api/cron/expire-holds", () => {
  beforeAll(() => setFlag("true"));
  const req = (auth?: string) => new Request("http://localhost:3000/api/cron/expire-holds", { headers: auth ? { authorization: auth } : {} });

  it("is 401 for missing, wrong, differently sized and non-bearer credentials", async () => {
    for (const auth of [undefined, "Bearer wrong", `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`, SECRET, "Bearer ", `bearer ${SECRET}`]) {
      const r = await cron.GET(req(auth));
      expect(r.status, String(auth)).toBe(401);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
  });
  it("is 200 with counts only and expires lapsed holds", async () => {
    const f = await createEligiblePlacement(database, admin.id, "WALL", deps(), 2);
    const staffCtx = { userId: admin.id };
    const { createQuote, sendQuote } = await import("../../src/modules/quotes/service");
    const { holdQuote } = await import("../../src/modules/reservations/service");
    const year = new Date().getUTCFullYear() + 1;
    const d = await createQuote(database.db as never, staffCtx, { organizationId: orgId, validUntil: `${year}-01-01T00:00:00Z`, holdDurationHours: 1, lines: [{ placementId: f.placementId, format: "WALL", startDate: "2031-02-01", endDate: "2031-02-08", quantity: 1, unitRatePesewas: 1, mediaPesewas: 1, productionPesewas: 0, discountPesewas: 0, taxPesewas: 0 }] });
    const s = await sendQuote(database.db as never, staffCtx, d.quote.id, { expectedVersion: d.quote.version });
    const past = new Date(Date.now() - 3 * 3_600_000);
    await holdQuote(database.db as never, staffCtx, s.quote.id, { expectedVersion: s.quote.version }, {}, { now: past });
    const r = await cron.GET(req(`Bearer ${SECRET}`));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = await r.json();
    expect(Object.keys(body).sort()).toEqual(["expiredHolds", "expiredQuotes", "releasedHolds"]);
    expect(body.expiredHolds).toBeGreaterThanOrEqual(1);
    expect((await database.pool.query(`SELECT count(*)::int n FROM reservation WHERE state = 'HELD' AND hold_expires_at < now()`)).rows[0].n).toBe(0);
    expect(cron.runtime).toBe("nodejs");
  });
});
