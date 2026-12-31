import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { insertOrganization } from "./helpers/release-b";
import { statementBooking, statementSite, verifiedPayment } from "./helpers/settlements";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as listRoute from "../../src/app/api/v1/admin/settlements/route";
import * as previewRoute from "../../src/app/api/v1/admin/settlements/preview/route";
import * as itemRoute from "../../src/app/api/v1/admin/settlements/[id]/route";
import * as approveRoute from "../../src/app/api/v1/admin/settlements/[id]/approve/route";
import * as payoutRoute from "../../src/app/api/v1/admin/settlements/[id]/record-payout/route";
import * as revisionRoute from "../../src/app/api/v1/admin/settlements/[id]/revision/route";
import * as downloadRoute from "../../src/app/api/v1/admin/settlements/[id]/download/route";
import * as agreementsRoute from "../../src/app/api/v1/admin/sites/[id]/agreements/route";
import * as renewalQuoteRoute from "../../src/app/api/v1/admin/leads/[id]/renewal-quote/route";

/** B10 routes on real PostgreSQL: flag gating (404 before any session or data read), authentication, origin, validation, headers and the full HTTP flow. */
let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let member: TestStaff;
let inactive: TestStaff;
let revoked: TestStaff;
const ID = randomUUID();
type Json = { data?: any; error?: { code: string; fields?: Record<string, string> }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  member = await makeStaff(database, { asStaff: false });
  inactive = await makeStaff(database, { active: false });
  revoked = await makeStaff(database);
  await deactivate(database, revoked.id);
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});
const setFlag = (value: string | undefined) => {
  if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
  else process.env.ENABLE_PILOT_PORTAL = value;
};
const tables = ["settlement", "settlement_payout", "host_agreement", "quote", "audit_event"];
/** The export budget counter is a legitimate side effect of the download GET, so it is only compared where no route may run (flag off). */
const snapshot = async (extra: string[] = []) => Object.fromEntries(await Promise.all([...tables, ...extra].map(async (t) => [t, (await q(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n])));

async function hitAll(cookie: string | undefined, origin?: string | null): Promise<Response[]> {
  const o = { ...(cookie ? { cookie } : {}), ...(origin !== undefined ? { origin } : {}) };
  const p = { id: ID };
  const body = { expectedVersion: 1 };
  return [
    await callRoute(listRoute.GET, "GET", "/x", o),
    await callRoute(previewRoute.GET, "GET", `/x?siteId=${ID}&period=2024-03`, o),
    await callRoute(itemRoute.GET, "GET", "/x", o, p),
    await callRoute(agreementsRoute.GET, "GET", "/x", o, p),
    await callRoute(downloadRoute.GET, "GET", "/x?format=csv", o, p),
    await callRoute(listRoute.POST, "POST", "/x", { ...o, body: { siteId: ID, period: "2024-03" } }),
    await callRoute(itemRoute.PATCH, "PATCH", "/x", { ...o, body }, p),
    await callRoute(approveRoute.POST, "POST", "/x", { ...o, body: { ...body, expectedInputHash: "a".repeat(64) } }, p),
    await callRoute(payoutRoute.POST, "POST", "/x", { ...o, body: { ...body, method: "BANK", externalReference: "R", paidOn: "2024-04-01", amountPesewas: 1 } }, p),
    await callRoute(revisionRoute.POST, "POST", "/x", { ...o, body: { reason: "R" } }, p),
    await callRoute(agreementsRoute.POST, "POST", "/x", { ...o, body: { shareBps: 1 } }, p),
    await callRoute(renewalQuoteRoute.POST, "POST", "/x", { ...o, body: {} }, p),
  ];
}
const MUTATIONS_FROM = 5;

describe("flag off: every settlement route is a plain 404 with no side effects", () => {
  for (const [name, value, appEnv] of [
    ["unset", undefined, "test"],
    ["false", "false", "test"],
    ["TRUE (not the literal)", "TRUE", "test"],
    ["true in production (fails closed)", "true", "production"],
  ] as const) {
    it(`404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      setFlag(value);
      process.env.APP_ENV = appEnv;
      const before = await snapshot(["rate_limit_window"]);
      for (const cookie of [admin.cookie, undefined]) {
        for (const r of await hitAll(cookie)) {
          expect(r.status).toBe(404);
          expect(r.headers.get("cache-control")).toBe("private, no-store");
          expect((await json(r)).error?.code).toBe("NOT_FOUND");
        }
      }
      expect(await snapshot(["rate_limit_window"])).toEqual(before);
      process.env.APP_ENV = "test";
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
    const rs = await hitAll(admin.cookie, "https://evil.example");
    for (const r of rs.slice(MUTATIONS_FROM)) expect(r.status).toBe(403);
    expect(await snapshot()).toEqual(before);
  });
});

describe("flag on: behaviour", () => {
  beforeAll(() => setFlag("true"));
  const call = (handler: Parameters<typeof callRoute>[0], method: string, params: Record<string, string>, body?: unknown, extra: Record<string, unknown> = {}, url = "/x") =>
    callRoute(handler, method, url, { cookie: admin.cookie, ...(body !== undefined ? { body } : {}), ...extra }, params);

  it("runs agreement, draft, approval, payout, download and revision over HTTP", async () => {
    const s = await statementSite(database.pool);
    const org = await insertOrganization(database.pool);
    const b = await statementBooking(database.pool, { staffId: admin.id, orgId: org }, [{ placementId: s.screenId, media: 10_001 }]);
    await verifiedPayment(database.pool, b.invoiceId, admin.id, 10_001, "2024-03-10T09:00:00Z", "SYNTHETIC-REF-9876");

    // blockers first: no agreement
    const blocked = await call(listRoute.POST, "POST", {}, { siteId: s.siteId, period: "2024-03" });
    expect(blocked.status).toBe(200);
    expect((await json(blocked)).data).toMatchObject({ created: false, settlement: null });
    expect(((await json(await call(previewRoute.GET, "GET", {}, undefined, {}, `/x?siteId=${s.siteId}&period=2024-03`))).data.calculation.blockers[0] as { code: string }).code).toBe("AGREEMENT_MISSING");
    expect((await q(`SELECT count(*)::int n FROM settlement`)).rows[0].n).toBe(0);

    // agreement: validation and creation
    const noShare = await call(agreementsRoute.POST, "POST", { id: s.siteId }, { effectiveFrom: "2024-01-01", agreementReference: "R", signedOn: "S", signedConfirmed: true, allocationMethod: "M" });
    expect(noShare.status).toBe(422);
    expect((await json(noShare)).error?.fields).toHaveProperty("shareBps");
    const ag = await call(agreementsRoute.POST, "POST", { id: s.siteId }, { shareBps: 2500, effectiveFrom: "2024-01-01", agreementReference: "SYNTHETIC-AGR", signedOn: "SYNTHETIC", signedConfirmed: true, allocationMethod: "SYNTHETIC pro rata" });
    expect(ag.status).toBe(201);
    expect((await json(await call(agreementsRoute.GET, "GET", { id: s.siteId }))).data.items).toHaveLength(1);

    const made = await call(listRoute.POST, "POST", {}, { siteId: s.siteId, period: "2024-03" }, { headers: { "idempotency-key": "create-key-0001" } });
    expect(made.status).toBe(201);
    const draft = (await json(made)).data.settlement;
    expect(draft).toMatchObject({ status: "DRAFT", amountDuePesewas: "2500", attributableReceiptsPesewas: "10001" });
    const replay = await call(listRoute.POST, "POST", {}, { siteId: s.siteId, period: "2024-03" }, { headers: { "idempotency-key": "create-key-0001" } });
    expect(replay.headers.get("idempotent-replay")).toBe("true");
    expect((await q(`SELECT count(*)::int n FROM settlement`)).rows[0].n).toBe(1);

    const list = await json(await call(listRoute.GET, "GET", {}, undefined, {}, `/x?siteId=${s.siteId}&status=DRAFT`));
    expect(list.data.items.map((i: { id: string }) => i.id)).toEqual([draft.id]);
    const patched = await call(itemRoute.PATCH, "PATCH", { id: draft.id }, { expectedVersion: draft.version });
    expect(patched.status).toBe(200);
    expect((await call(itemRoute.PATCH, "PATCH", { id: draft.id }, { expectedVersion: draft.version })).status).toBe(409);
    const v2 = (await json(patched)).data.settlement;

    // approval needs the hash the reviewer saw
    expect((await call(approveRoute.POST, "POST", { id: draft.id }, { expectedVersion: v2.version, expectedInputHash: "b".repeat(64) })).status).toBe(409);
    expect((await call(approveRoute.POST, "POST", { id: draft.id }, { expectedVersion: v2.version, expectedInputHash: "short" })).status).toBe(422);
    const ok = await call(approveRoute.POST, "POST", { id: draft.id }, { expectedVersion: v2.version, expectedInputHash: v2.inputHash }, { headers: { "idempotency-key": "approve-key-0001" } });
    expect(ok.status).toBe(200);
    const approved = (await json(ok)).data;
    expect(approved.status).toBe("APPROVED");
    expect((await call(approveRoute.POST, "POST", { id: draft.id }, { expectedVersion: v2.version, expectedInputHash: v2.inputHash }, { headers: { "idempotency-key": "approve-key-0001" } })).headers.get("idempotent-replay")).toBe("true");

    // payout
    const paid = await call(payoutRoute.POST, "POST", { id: draft.id }, { expectedVersion: approved.version, method: "MOMO", externalReference: "SYNTHETIC-MOMO-5555", paidOn: "2024-04-10", amountPesewas: "2500" });
    expect(paid.status).toBe(200);
    const detail = (await json(paid)).data;
    expect(detail.settlement.status).toBe("PAID");
    expect(detail.payout).toMatchObject({ externalReferenceMasked: "***5555", amountPesewas: "2500" });
    expect(JSON.stringify(detail)).not.toContain("SYNTHETIC-MOMO-5555");
    expect((await json(await call(itemRoute.GET, "GET", { id: draft.id }))).data.timeline.map((t: { action: string }) => t.action)).toEqual(expect.arrayContaining(["SETTLEMENT_APPROVED", "SETTLEMENT_PAYOUT_RECORDED"]));

    // downloads: staff only, attachment, no-store, nosniff, masked refs
    for (const [format, type] of [["html", "text/html"], ["csv", "text/csv"]] as const) {
      const r = await call(downloadRoute.GET, "GET", { id: draft.id }, undefined, {}, `/x?format=${format}`);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain(type);
      expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="host-statement-2024-03-r1-[0-9a-f]{8}\.(html|csv)"$/);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      const text = await r.text();
      expect(text).toContain("Prepared manually; no transfer is made by this system");
      expect(text).toContain("***9876");
      expect(text).not.toContain("SYNTHETIC-REF-9876");
      expect(text).not.toContain("SYNTHETIC-MOMO-5555");
    }
    expect((await call(downloadRoute.GET, "GET", { id: draft.id }, undefined, {}, "/x?format=pdf")).status).toBe(422);
    expect((await call(downloadRoute.GET, "GET", { id: randomUUID() })).status).toBe(404);
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE action = 'SETTLEMENT_DOWNLOADED'`)).rows[0].n).toBe(2);

    // a correction revision
    const rev = await call(revisionRoute.POST, "POST", { id: draft.id }, { reason: "SYNTHETIC correction" });
    expect(rev.status).toBe(201);
    expect((await json(rev)).data.settlement).toMatchObject({ revision: 2, status: "DRAFT", supersedesId: draft.id });
  });

  it("validates ids and bodies, and never echoes internals", async () => {
    expect((await call(itemRoute.GET, "GET", { id: "not-a-uuid" })).status).toBe(404);
    expect((await call(agreementsRoute.GET, "GET", { id: randomUUID() })).status).toBe(404);
    expect((await call(listRoute.GET, "GET", {}, undefined, {}, "/x?limit=0")).status).toBe(422);
    expect((await call(previewRoute.GET, "GET", {}, undefined, {}, "/x?siteId=nope&period=2024-13")).status).toBe(422);
    const bad = await callRoute(listRoute.POST, "POST", "/x", { cookie: admin.cookie, rawBody: "{nope" });
    expect(bad.status).toBe(400);
    const text = JSON.stringify(await json(await call(listRoute.POST, "POST", {}, { siteId: "x", period: "y", extra: 1 })));
    expect(text).not.toMatch(/select |insert |constraint|stack/i);
  });

  it("limits downloads to the export budget (429 with Retry-After)", async () => {
    const s = await makeStaff(database);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await callRoute(downloadRoute.GET, "GET", "/x?format=csv", { cookie: s.cookie }, { id: randomUUID() })).status);
    expect(codes.slice(0, 10).every((c) => c === 404)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });
});
