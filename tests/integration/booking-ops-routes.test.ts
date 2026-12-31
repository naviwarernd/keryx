import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { confirmedBooking, paymentBody, verifyBody } from "./helpers/billing";
import { insertOrganization, insertRow } from "./helpers/release-b";
import * as billing from "../../src/modules/billing/service";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as transitionRoute from "../../src/app/api/v1/admin/bookings/[id]/transition/route";
import * as scheduleRoute from "../../src/app/api/v1/admin/bookings/[id]/schedule/route";
import * as creativeRoute from "../../src/app/api/v1/admin/bookings/[id]/creative-approval/route";
import * as exceptionRoute from "../../src/app/api/v1/admin/bookings/[id]/report-exception/route";
import * as cancelRoute from "../../src/app/api/v1/admin/bookings/[id]/cancel/route";
import * as operationsRoute from "../../src/app/api/v1/admin/bookings/[id]/operations/route";
import * as incidentsRoute from "../../src/app/api/v1/admin/placements/[id]/incidents/route";
import * as resolveRoute from "../../src/app/api/v1/admin/incidents/[id]/resolve/route";

let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let member: TestStaff;
let inactive: TestStaff;
let revoked: TestStaff;
let orgId: string;
type Json = { data?: any; error?: { code: string; fields?: Record<string, string> }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const ID = randomUUID();
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  member = await makeStaff(database, { asStaff: false });
  inactive = await makeStaff(database, { active: false });
  revoked = await makeStaff(database);
  await deactivate(database, revoked.id);
  orgId = await insertOrganization(database.pool, { display_name: "SYNTHETIC booking ops route org" });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: member.id, role: "ADVERTISER_ADMIN", status: "ACTIVE" });
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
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
const tables = ["booking", "booking_schedule", "booking_gate_record", "booking_activation", "booking_cancellation", "incident", "reservation", "audit_event", "idempotency", "rate_limit_window"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await q(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));

async function hitAll(cookie: string | undefined, origin?: string | null): Promise<Response[]> {
  const o = { ...(cookie ? { cookie } : {}), ...(origin !== undefined ? { origin } : {}) };
  const p = { id: ID };
  const body = { expectedVersion: 1, reason: "Reason" };
  return [
    await callRoute(operationsRoute.GET, "GET", "/x", o, p),
    await callRoute(incidentsRoute.GET, "GET", "/x", o, p),
    await callRoute(transitionRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, target: "SCHEDULED" } }, p),
    await callRoute(scheduleRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, operatingWindow: "a", deviceReference: "b" } }, p),
    await callRoute(creativeRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(exceptionRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(cancelRoute.POST, "POST", "/x", { ...o, body: { ...body, financialHandling: "NO_REFUND_DUE" } }, p),
    await callRoute(incidentsRoute.POST, "POST", "/x", { ...o, body: { cause: "x" } }, p),
    await callRoute(resolveRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, response: "x" } }, p),
  ];
}
const MUTATIONS_FROM = 2;
const GETS = 2;

describe("flag off: every booking operations route is a plain 404 with no side effects", () => {
  for (const [name, value, appEnv] of [
    ["unset", undefined, "test"],
    ["false", "false", "test"],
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
    ["an organization member who is not staff (foreign organization)", () => member],
    ["inactive staff", () => inactive],
    ["revoked staff", () => revoked],
  ] as const) {
    it(`rejects ${name} with 403 and changes nothing`, async () => {
      const b = await confirmedBooking(database, admin.id, orgId);
      const before = await snapshot();
      for (const r of await hitAll(who().cookie)) expect(r.status).toBe(403);
      const r = await callRoute(incidentsRoute.POST, "POST", "/x", { cookie: who().cookie, body: { cause: "x" } }, { id: b.placementId });
      expect(r.status).toBe(403);
      expect(await snapshot()).toEqual(before);
    });
  }
  it("refuses a foreign origin on every mutation before any work", async () => {
    const before = await snapshot();
    const rs = await hitAll(admin.cookie, "https://evil.example");
    for (const r of rs.slice(MUTATIONS_FROM)) expect(r.status).toBe(403);
    expect(rs.length).toBeGreaterThan(GETS);
    expect(await snapshot()).toEqual(before);
  });
});

describe("flag on: the booking lifecycle through the routes", () => {
  beforeAll(() => setFlag("true"));
  const T = (id: string) => ({ id });
  const post = (h: typeof transitionRoute.POST, id: string, body: unknown, headers: Record<string, string> = {}) => callRoute(h, "POST", "/x", { cookie: admin.cookie, body, headers }, T(id));
  const opsOf = async (id: string) => (await json(await callRoute(operationsRoute.GET, "GET", "/x", { cookie: admin.cookie }, T(id)))).data;

  it("lists blockers as a 409 with a code per blocker, then schedules once the gates are met, with replay", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const id = b.booking.id;
    let view = await opsOf(id);
    expect(view).toMatchObject({ status: "CONFIRMED", blocked: false, creative: { approved: false } });
    expect(view.transitions[0]).toMatchObject({ target: "SCHEDULED" });
    expect(view.transitions[0].blockers.map((x: { code: string }) => x.code).sort()).toEqual(["CREATIVE_NOT_APPROVED", "PAYMENT_NOT_PAID", "SCHEDULE_NOT_RECORDED"]);

    const blocked = await post(transitionRoute.POST, id, { expectedVersion: view.version, target: "SCHEDULED" });
    expect(blocked.status).toBe(409);
    const bj = await json(blocked);
    expect(bj.error?.code).toBe("TRANSITION_BLOCKED");
    expect(Object.keys(bj.error!.fields!).sort()).toEqual(["CREATIVE_NOT_APPROVED", "PAYMENT_NOT_PAID", "SCHEDULE_NOT_RECORDED"]);

    const rep = await billing.recordPayment(database.db as never, { userId: admin.id }, b.invoice.id, paymentBody(b.total.toString()));
    await billing.verifyPayment(database.db as never, { userId: admin.id }, rep.payments[0]!.id, verifyBody(1));
    const s = await post(scheduleRoute.POST, id, { expectedVersion: view.version, operatingWindow: "SYNTHETIC 06:00 to 22:00", deviceReference: "SYNTHETIC-DEVICE-1" });
    expect(s.status).toBe(200);
    view = (await json(s)).data;
    const c = await post(creativeRoute.POST, id, { expectedVersion: view.version, reason: "SYNTHETIC approval seen offline" });
    expect(c.status).toBe(200);
    view = (await json(c)).data;
    expect((await post(transitionRoute.POST, id, { expectedVersion: view.version - 1, target: "SCHEDULED" })).status).toBe(409);
    const ok = await post(transitionRoute.POST, id, { expectedVersion: view.version, target: "SCHEDULED" }, { "idempotency-key": "route-idem-0001" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("idempotent-replay")).toBeNull();
    expect((await json(ok)).data.status).toBe("SCHEDULED");
    const replay = await post(transitionRoute.POST, id, { expectedVersion: view.version, target: "SCHEDULED" }, { "idempotency-key": "route-idem-0001" });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(await post(transitionRoute.POST, id, { expectedVersion: view.version + 1, target: "COMPLETED" }, { "idempotency-key": "route-idem-0001" }))).error?.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await json(await post(transitionRoute.POST, id, { expectedVersion: view.version + 1, target: "BOGUS" }))).error?.code).toBe("VALIDATION_ERROR");
    expect((await post(transitionRoute.POST, id, { expectedVersion: view.version + 1, target: "SCHEDULED" })).status).toBe(422);
  });

  it("cancels through the route and opens, lists and resolves incidents", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const id = b.booking.id;
    const v = (await opsOf(id)).version;
    const bad = await post(cancelRoute.POST, id, { expectedVersion: v, reason: "SYNTHETIC", financialHandling: "REFUND_REQUIRED" });
    expect(bad.status).toBe(422);
    const done = await post(cancelRoute.POST, id, { expectedVersion: v, reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE" });
    expect(done.status).toBe(200);
    expect((await json(done)).data).toMatchObject({ status: "CANCELLED", cancellation: { financialHandling: "NO_REFUND_DUE", releasedReservations: 1 } });

    const o = await post(incidentsRoute.POST, b.placementId, { cause: "SYNTHETIC cause text", response: "SYNTHETIC response" });
    expect(o.status).toBe(201);
    const inc = (await json(o)).data;
    expect(inc).toMatchObject({ state: "OPEN", placementId: b.placementId });
    const list = await callRoute(incidentsRoute.GET, "GET", "/x?state=OPEN", { cookie: admin.cookie }, T(b.placementId));
    expect((await json(list)).data.map((i: { id: string }) => i.id)).toEqual([inc.id]);
    expect((await post(resolveRoute.POST, inc.id, { expectedVersion: 9, response: "x" })).status).toBe(409);
    const r = await post(resolveRoute.POST, inc.id, { expectedVersion: 1, response: "SYNTHETIC fix", makegoodDecision: "NONE" });
    expect(r.status).toBe(200);
    expect((await json(r)).data).toMatchObject({ state: "RESOLVED", makegoodDecision: "NONE" });
    expect((await post(resolveRoute.POST, inc.id, { expectedVersion: 2, response: "again" })).status).toBe(422);
    expect((await callRoute(incidentsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { cause: "x" } }, T("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });

  it("audit rows written by the booking commands carry no free text, names or emails", async () => {
    const rows = (await q(`SELECT action, metadata FROM audit_event WHERE entity_type IN ('booking', 'incident')`)).rows;
    const text = JSON.stringify(rows);
    for (const secret of ["SYNTHETIC approval seen offline", "SYNTHETIC-DEVICE-1", "SYNTHETIC 06:00", "SYNTHETIC cause text", "SYNTHETIC response", "SYNTHETIC fix", "@example.test"]) expect(text).not.toContain(secret);
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["BOOKING_SCHEDULED", "BOOKING_CANCELLED", "INCIDENT_OPENED", "INCIDENT_RESOLVED"]));
  });

  it("the report exception route records an audited exception on a live booking", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const v = (await opsOf(b.booking.id)).version;
    const r = await post(exceptionRoute.POST, b.booking.id, { expectedVersion: v, reason: "SYNTHETIC exception" });
    expect(r.status).toBe(200);
    expect((await json(r)).data.reportEvidence).toMatchObject({ approved: true, source: "EXCEPTION" });
    expect((await post(exceptionRoute.POST, b.booking.id, { expectedVersion: v, reason: "stale" })).status).toBe(409);
  });
});
