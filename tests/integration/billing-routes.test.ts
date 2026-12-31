import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { confirmedBooking, paymentBody, verifyBody } from "./helpers/billing";
import { insertOrganization, insertRow } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as bookingsRoute from "../../src/app/api/v1/admin/bookings/route";
import * as bookingRoute from "../../src/app/api/v1/admin/bookings/[id]/route";
import * as reissueRoute from "../../src/app/api/v1/admin/bookings/[id]/invoice/route";
import * as paymentsRoute from "../../src/app/api/v1/admin/invoices/[id]/payments/route";
import * as refundsRoute from "../../src/app/api/v1/admin/invoices/[id]/refunds/route";
import * as voidRoute from "../../src/app/api/v1/admin/invoices/[id]/void/route";
import * as verifyRoute from "../../src/app/api/v1/admin/payments/[id]/verify/route";
import * as rejectRoute from "../../src/app/api/v1/admin/payments/[id]/reject/route";
import * as reverseRoute from "../../src/app/api/v1/admin/payments/[id]/reverse/route";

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

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  member = await makeStaff(database, { asStaff: false });
  inactive = await makeStaff(database, { active: false });
  revoked = await makeStaff(database);
  await deactivate(database, revoked.id);
  orgId = await insertOrganization(database.pool, { display_name: "SYNTHETIC billing route org" });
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
const tables = ["booking", "invoice", "payment_record", "payment_adjustment", "audit_event", "rate_limit_window"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await database.pool.query(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));

async function hitAll(cookie: string | undefined, origin?: string | null): Promise<Response[]> {
  const o = { ...(cookie ? { cookie } : {}), ...(origin !== undefined ? { origin } : {}) };
  const p = { id: ID };
  const body = { expectedVersion: 1, reason: "Reason" };
  return [
    await callRoute(bookingsRoute.GET, "GET", "/x", o),
    await callRoute(bookingRoute.GET, "GET", "/x", o, p),
    await callRoute(reissueRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(paymentsRoute.POST, "POST", "/x", { ...o, body: paymentBody(5) }, p),
    await callRoute(refundsRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(voidRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(verifyRoute.POST, "POST", "/x", { ...o, body: verifyBody(1) }, p),
    await callRoute(rejectRoute.POST, "POST", "/x", { ...o, body }, p),
    await callRoute(reverseRoute.POST, "POST", "/x", { ...o, body }, p),
  ];
}

describe("flag off: every billing and booking route is a plain 404 with no side effects", () => {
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
      const r = await callRoute(paymentsRoute.POST, "POST", "/x", { cookie: who().cookie, body: paymentBody(5) }, { id: b.invoice.id });
      expect(r.status).toBe(403);
      expect(await snapshot()).toEqual(before);
    });
  }
  it("refuses a foreign origin on every mutation before any work", async () => {
    const before = await snapshot();
    // GET routes carry no origin check; the seven mutations all fail with 403 before any work.
    const rs = await hitAll(admin.cookie, "https://evil.example");
    for (const r of rs.slice(2)) expect(r.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });
});

describe("flag on: behaviour", () => {
  beforeAll(() => setFlag("true"));
  const post = (handler: typeof paymentsRoute.POST, id: string, body: unknown, extra: Record<string, unknown> = {}) => callRoute(handler, "POST", "/x", { cookie: admin.cookie, body, ...extra }, { id });

  it("records, verifies, refunds, reverses and voids over HTTP, with the derived status in every response", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const rec = await post(paymentsRoute.POST, b.invoice.id, paymentBody(1070, { reference: "ROUTE-REF-1" }));
    expect(rec.status).toBe(201);
    expect(rec.headers.get("cache-control")).toBe("private, no-store");
    const recorded = (await json(rec)).data;
    expect(recorded.summary).toMatchObject({ status: "UNPAID", awaitingVerification: 1 });
    const dup = await post(paymentsRoute.POST, b.invoice.id, paymentBody(1070, { reference: "route-ref-1" }));
    expect(dup.status).toBe(409);
    expect((await json(dup)).error?.code).toBe("DUPLICATE_PAYMENT");
    const pid = recorded.payments[0].id;

    // a client cannot set the state or the status
    const forged = await post(paymentsRoute.POST, b.invoice.id, { ...paymentBody(5), state: "VERIFIED", status: "PAID" });
    expect(forged.status).toBe(422);
    const noConfirm = await post(verifyRoute.POST, pid, { expectedVersion: 1, clearanceRef: "STATEMENT-1" });
    expect(noConfirm.status).toBe(422);
    expect((await json(noConfirm)).error?.fields).toHaveProperty("confirmClearedFunds");
    const stale = await post(verifyRoute.POST, pid, verifyBody(5));
    expect(stale.status).toBe(409);
    const ver = await post(verifyRoute.POST, pid, verifyBody(1));
    expect(ver.status).toBe(200);
    expect((await json(ver)).data.summary).toMatchObject({ status: "PAID", netPesewas: "1070" });
    expect((await post(verifyRoute.POST, pid, verifyBody(2))).status).toBe(422);

    const detail = await json(await callRoute(bookingRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: b.booking.id }));
    expect(detail.data.booking).toMatchObject({ id: b.booking.id, status: "CONFIRMED", organizationName: "SYNTHETIC billing route org" });
    expect(detail.data.payment).toMatchObject({ status: "PAID" });
    expect(detail.data.invoices[0].payments[0]).toMatchObject({ state: "VERIFIED", clearanceRef: "SYNTHETIC-STATEMENT-LINE-7" });
    const list = await json(await callRoute(bookingsRoute.GET, "GET", "/x?status=CONFIRMED", { cookie: admin.cookie }));
    expect(list.data.items.find((i: { id: string }) => i.id === b.booking.id)).toMatchObject({ paymentStatus: "PAID", invoice: { reference: b.invoice.reference } });

    const refund = await post(refundsRoute.POST, b.invoice.id, { paymentId: pid, expectedPaymentVersion: 2, kind: "REFUND", amountPesewas: 2000, reason: "Too much" });
    expect(refund.status).toBe(409);
    expect((await json(refund)).error?.code).toBe("REFUND_EXCEEDS_NET");
    const ok = await post(refundsRoute.POST, b.invoice.id, { paymentId: pid, expectedPaymentVersion: 2, kind: "REFUND", amountPesewas: 70, reason: "Goodwill" });
    expect(ok.status).toBe(201);
    expect((await json(ok)).data.summary).toMatchObject({ status: "PARTIAL", netPesewas: "1000" });
    expect((await post(reverseRoute.POST, pid, { expectedVersion: 2, reason: "Recall" })).status).toBe(422);

    // second booking: reject, void and reissue
    const c = await confirmedBooking(database, admin.id, orgId);
    const r2 = (await json(await post(paymentsRoute.POST, c.invoice.id, paymentBody(100)))).data.payments[0];
    expect((await post(voidRoute.POST, c.invoice.id, { expectedVersion: 1, reason: "Void now" })).status).toBe(422);
    expect((await post(rejectRoute.POST, r2.id, { expectedVersion: 1, reason: "Not on statement" })).status).toBe(200);
    const voided = await post(voidRoute.POST, c.invoice.id, { expectedVersion: 1, reason: "Wording fix" });
    expect(voided.status).toBe(200);
    expect((await json(voided)).data.invoice.state).toBe("VOID");
    const re = await post(reissueRoute.POST, c.booking.id, { reason: "Corrected wording" });
    expect(re.status).toBe(201);
    expect((await json(re)).data.invoice).toMatchObject({ state: "ISSUED", totalPesewas: c.invoice.totalPesewas });
  });

  it("validates ids and bodies, and never echoes internals", async () => {
    expect((await post(paymentsRoute.POST, "not-a-uuid", paymentBody(5))).status).toBe(404);
    expect((await post(verifyRoute.POST, randomUUID(), verifyBody(1))).status).toBe(404);
    expect((await callRoute(bookingRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: randomUUID() })).status).toBe(404);
    expect((await callRoute(bookingsRoute.GET, "GET", "/x?limit=0", { cookie: admin.cookie })).status).toBe(422);
    expect((await callRoute(bookingsRoute.GET, "GET", "/x?status=NOPE", { cookie: admin.cookie })).status).toBe(422);
    const b = await confirmedBooking(database, admin.id, orgId);
    const bad = await callRoute(paymentsRoute.POST, "POST", "/x", { cookie: admin.cookie, rawBody: "{nope" }, { id: b.invoice.id });
    expect(bad.status).toBe(400);
    const text = JSON.stringify(await json(await post(paymentsRoute.POST, b.invoice.id, paymentBody(-1))));
    expect(text).not.toMatch(/select |insert |constraint|stack/i);
  });
});
