import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";
import { confirmedBooking } from "./helpers/billing";
import { insertOrganization } from "./helpers/release-b";
import { statementBooking, statementSite, verifiedPayment } from "./helpers/settlements";
import { enumerateReleaseB } from "../helpers/route-enumerator";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as scheduleRoute from "../../src/app/api/v1/admin/bookings/[id]/schedule/route";
import * as exceptionRoute from "../../src/app/api/v1/admin/bookings/[id]/report-exception/route";
import * as cancelRoute from "../../src/app/api/v1/admin/bookings/[id]/cancel/route";
import * as settlementsRoute from "../../src/app/api/v1/admin/settlements/route";
import * as approveRoute from "../../src/app/api/v1/admin/settlements/[id]/approve/route";
import * as payoutRoute from "../../src/app/api/v1/admin/settlements/[id]/record-payout/route";
import * as agreementsRoute from "../../src/app/api/v1/admin/sites/[id]/agreements/route";

/**
 * Idempotency replays across the Release B endpoints that accept an Idempotency-Key. Each replay must return the first response, flag it
 * with Idempotent-Replay, write nothing, and a reused key with a different body must be an IDEMPOTENCY_CONFLICT.
 * The last test fails when a route starts reading the header without a replay test being named for it here.
 */
let database: TestDatabase;
let admin: TestStaff;
let orgId: string;
type Json = { data?: any; error?: { code: string }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
const versionOf = async (id: string) => Number((await q(`SELECT version FROM booking WHERE id = $1`, [id])).rows[0].version);
const KEY = () => `replay-${randomUUID()}`;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true" });
  admin = await makeStaff(database);
  orgId = await insertOrganization(database.pool, { display_name: "SYNTHETIC idempotency org" });
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});

type Handler = Parameters<typeof callRoute>[0];
const post = (handler: Handler, id: string, body: unknown, key?: string) => callRoute(handler, "POST", "/x", { cookie: admin.cookie, body, headers: key ? { "idempotency-key": key } : {} }, { id });
const world = async () => ({ audit: await count("audit_event"), gate: await count("booking_gate_record"), schedule: await count("booking_schedule"), cancel: await count("booking_cancellation"), settlement: await count("settlement"), payout: await count("settlement_payout"), reservation: await count("reservation") });

describe("replays", () => {
  it("schedule: the same key and body replays, nothing is written twice, a changed body under the same key conflicts", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const body = { expectedVersion: await versionOf(b.booking.id), operatingWindow: "06:00-22:00", deviceReference: "SYNTH-DEVICE-1" };
    const key = KEY();
    const first = await post(scheduleRoute.POST, b.booking.id, body, key);
    expect(first.status).toBe(200);
    expect(first.headers.get("idempotent-replay")).toBeNull();
    const firstData = (await json(first)).data;
    const before = await world();
    const replay = await post(scheduleRoute.POST, b.booking.id, body, key);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(replay)).data).toEqual(firstData);
    expect(await world()).toEqual(before);
    const changed = await post(scheduleRoute.POST, b.booking.id, { ...body, deviceReference: "SYNTH-DEVICE-2" }, key);
    expect([changed.status, (await json(changed)).error?.code]).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    expect(await world()).toEqual(before);
    // Without a key a repeat is a stale-version conflict, never a second write.
    expect((await post(scheduleRoute.POST, b.booking.id, body)).status).toBe(409);
  });

  it("report exception: replay writes one gate record", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const body = { expectedVersion: await versionOf(b.booking.id), reason: "SYNTHETIC exception reason" };
    const key = KEY();
    const first = await post(exceptionRoute.POST, b.booking.id, body, key);
    expect(first.status).toBe(200);
    const gates = await count("booking_gate_record");
    const replay = await post(exceptionRoute.POST, b.booking.id, body, key);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect(await count("booking_gate_record")).toBe(gates);
    const changed = await post(exceptionRoute.POST, b.booking.id, { ...body, reason: "SYNTHETIC other reason" }, key);
    expect((await json(changed)).error?.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("cancel: replay returns the first result with one cancellation row and one set of released holds", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const body = { expectedVersion: await versionOf(b.booking.id), reason: "SYNTHETIC cancel", financialHandling: "NO_REFUND_DUE" };
    const key = KEY();
    const first = await post(cancelRoute.POST, b.booking.id, body, key);
    expect(first.status).toBe(200);
    const firstData = (await json(first)).data;
    const before = await world();
    const replay = await post(cancelRoute.POST, b.booking.id, body, key);
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(replay)).data).toEqual(firstData);
    expect(await world()).toEqual(before);
    expect((await q(`SELECT count(*)::int n FROM booking_cancellation WHERE booking_id = $1`, [b.booking.id])).rows[0].n).toBe(1);
    // A different key on the cancelled booking is a real second attempt and is refused.
    const second = await post(cancelRoute.POST, b.booking.id, { ...body, expectedVersion: firstData.version }, KEY());
    expect(second.status).toBeGreaterThanOrEqual(409);
  });

  it("settlement create, approve and payout: every replay returns the first response and writes nothing", async () => {
    const c = { cookie: admin.cookie };
    const site = await statementSite(database.pool);
    const b = await statementBooking(database.pool, { staffId: admin.id }, [{ placementId: site.screenId, media: 10_001 }]);
    await verifiedPayment(database.pool, b.invoiceId, admin.id, 10_001, "2024-03-10T09:00:00Z");
    expect((await callRoute(agreementsRoute.POST, "POST", "/x", { ...c, body: { shareBps: 2500, effectiveFrom: "2024-01-01", agreementReference: "SYNTHETIC-AGR", signedOn: "SYNTHETIC", signedConfirmed: true, allocationMethod: "SYNTHETIC pro rata" } }, { id: site.siteId })).status).toBe(201);

    const createKey = KEY();
    const createBody = { siteId: site.siteId, period: "2024-03" };
    const created = await callRoute(settlementsRoute.POST, "POST", "/x", { ...c, body: createBody, headers: { "idempotency-key": createKey } });
    expect(created.status).toBe(201);
    const st = (await json(created)).data.settlement;
    let before = await world();
    const createReplay = await callRoute(settlementsRoute.POST, "POST", "/x", { ...c, body: createBody, headers: { "idempotency-key": createKey } });
    expect(createReplay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(createReplay)).data.settlement.id).toBe(st.id);
    expect(await world()).toEqual(before);

    const approveKey = KEY();
    const approveBody = { expectedVersion: st.version, expectedInputHash: st.inputHash };
    const approved = await post(approveRoute.POST, st.id, approveBody, approveKey);
    expect(approved.status).toBe(200);
    const approvedData = (await json(approved)).data;
    before = await world();
    const approveReplay = await post(approveRoute.POST, st.id, approveBody, approveKey);
    expect(approveReplay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(approveReplay)).data).toEqual(approvedData);
    expect(await world()).toEqual(before);
    expect((await json(await post(approveRoute.POST, st.id, { ...approveBody, expectedInputHash: "b".repeat(64) }, approveKey))).error?.code).toBe("IDEMPOTENCY_CONFLICT");

    const payKey = KEY();
    const payBody = { expectedVersion: approvedData.version, method: "MOMO", externalReference: "SYNTHETIC-MOMO-1234", paidOn: "2024-04-10", amountPesewas: "2500" };
    const paid = await post(payoutRoute.POST, st.id, payBody, payKey);
    expect(paid.status).toBe(200);
    const paidData = (await json(paid)).data;
    before = await world();
    const payReplay = await post(payoutRoute.POST, st.id, payBody, payKey);
    expect(payReplay.headers.get("idempotent-replay")).toBe("true");
    expect((await json(payReplay)).data).toEqual(paidData);
    expect(await world()).toEqual(before);
    expect(await count("settlement_payout")).toBe(1);
    // A second payout with a new key on a PAID statement is refused, never a duplicate payout record.
    expect((await post(payoutRoute.POST, st.id, { ...payBody, expectedVersion: paidData.settlement.version }, KEY())).status).toBeGreaterThanOrEqual(409);
    expect(await count("settlement_payout")).toBe(1);
  });
});

describe("coverage", () => {
  /** Where each idempotent route has its replay test. Quotes, transitions and renewals have long-standing tests in their own files. */
  const COVERED_BY: Record<string, string> = {
    "api/v1/admin/bookings/[id]/cancel": "tests/integration/idempotency-replays.test.ts",
    "api/v1/admin/bookings/[id]/schedule": "tests/integration/idempotency-replays.test.ts",
    "api/v1/admin/bookings/[id]/report-exception": "tests/integration/idempotency-replays.test.ts",
    "api/v1/admin/settlements": "tests/integration/idempotency-replays.test.ts",
    "api/v1/admin/settlements/[id]/approve": "tests/integration/idempotency-replays.test.ts",
    "api/v1/admin/settlements/[id]/record-payout": "tests/integration/idempotency-replays.test.ts",
    "api/v1/admin/bookings/[id]/transition": "tests/integration/booking-ops-routes.test.ts",
    "api/v1/admin/bookings/[id]/creative-approval": "tests/integration/booking-ops.test.ts",
    "api/v1/admin/quotes/[id]/hold": "tests/integration/reservations-routes.test.ts",
    "api/v1/admin/quotes/[id]/release": "tests/integration/reservations-routes.test.ts",
    "api/v1/admin/quotes/[id]/confirm": "tests/integration/reservations-routes.test.ts",
    "api/v1/portal/bookings/[id]/renewal": "tests/integration/portal-renewal.test.ts",
  };

  it("every Release B route that reads Idempotency-Key has a named replay test that exists and mentions replays", () => {
    const keyed = enumerateReleaseB().filter((e) => e.kind === "api" && /idempotency-key/i.test(readFileSync(`src/app/${e.file}`, "utf8"))).map((e) => e.route);
    expect(keyed.length).toBeGreaterThanOrEqual(12);
    const unmapped = keyed.filter((r) => !COVERED_BY[r]);
    expect(unmapped, `idempotent routes without a replay test: ${unmapped.join(", ")}`).toEqual([]);
    for (const [route, file] of Object.entries(COVERED_BY)) {
      expect(keyed, `${route} no longer reads Idempotency-Key`).toContain(route);
      expect(readFileSync(file, "utf8"), `${file} should test replays`).toMatch(/replay|idempoten/i);
    }
  });

  it("endpoints that create records without a key are protected another way: duplicate payment references are unique", async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const body = { method: "MOMO", provider: "SYNTHETIC-NET", reference: `DUP-${randomUUID().slice(0, 8)}`, amountPesewas: 5, currency: "GHS", reportedAt: new Date(Date.now() - 60_000).toISOString() };
    const { default: _unused } = { default: null };
    void _unused;
    const paymentsRoute = await import("../../src/app/api/v1/admin/invoices/[id]/payments/route");
    const first = await callRoute(paymentsRoute.POST, "POST", "/x", { cookie: admin.cookie, body }, { id: b.invoice.id });
    expect(first.status).toBe(201);
    const second = await callRoute(paymentsRoute.POST, "POST", "/x", { cookie: admin.cookie, body }, { id: b.invoice.id });
    expect(second.status).toBeGreaterThanOrEqual(409);
    expect((await q(`SELECT count(*)::int n FROM payment_record WHERE invoice_id = $1`, [b.invoice.id])).rows[0].n).toBe(1);
  });
});
