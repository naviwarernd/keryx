import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, ORIGIN, type TestStaff } from "./helpers/admin";
import { insertApprovedVersion, insertBookingFixture, insertRow, makeBookingLive, type BookingFixture } from "./helpers/release-b";
import { makePng } from "../../src/modules/creatives/fixtures";
import { createMapping } from "../../src/modules/delivery/service";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as importRoute from "../../src/app/api/v1/admin/delivery/import/route";
import * as batchesRoute from "../../src/app/api/v1/admin/delivery/batches/route";
import * as mappingsRoute from "../../src/app/api/v1/admin/delivery/mappings/route";
import * as deactivateRoute from "../../src/app/api/v1/admin/delivery/mappings/[id]/deactivate/route";
import * as bookingDeliveryRoute from "../../src/app/api/v1/admin/bookings/[id]/delivery/route";
import * as evidenceRoute from "../../src/app/api/v1/admin/bookings/[id]/evidence/route";
import * as evidenceTokenRoute from "../../src/app/api/v1/admin/bookings/[id]/evidence/upload-token/route";
import * as reportsRoute from "../../src/app/api/v1/admin/bookings/[id]/reports/route";
import * as publishRoute from "../../src/app/api/v1/admin/reports/[id]/publish/route";
import * as reviewRoute from "../../src/app/api/v1/admin/evidence/[id]/review/route";
import * as evidenceDownloadRoute from "../../src/app/api/v1/admin/evidence/[id]/download/route";
import * as evidenceTestUploadRoute from "../../src/app/api/v1/admin/evidence-assets/[id]/test-upload/route";
import * as portalReportsRoute from "../../src/app/api/v1/portal/bookings/[id]/reports/route";
import * as portalDownloadRoute from "../../src/app/api/v1/portal/bookings/[id]/reports/[reportId]/download/route";

/** B9 routes on real PostgreSQL: flag gating, authentication, origin, body bounds, rate limit, and the evidence, import and report flows end to end. */
let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let inactive: TestStaff;
let owner: TestStaff;
let viewer: TestStaff;
let revoked: TestStaff;
let foreign: TestStaff;
let sx: BookingFixture;
let wx: BookingFixture;
let other: BookingFixture;
let versionId: string;
const ID = randomUUID();
type Json = { data?: any; error?: { code: string; fields?: Record<string, string> }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
const tables = ["delivery_event", "ingestion_batch", "delivery_coverage", "evidence", "report", "file_asset", "delivery_device_map", "delivery_creative_map", "audit_event"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)])));
const fixtureCsv = readFileSync(new URL("../fixtures/synthetic-screen-log.csv", import.meta.url), "utf8");
const mapping = { sourceSystem: "synthetic-cms", columns: { eventId: "event_id", deviceRef: "device_id", creativeRef: "creative_id", startedAt: "started_at", duration: "duration_s", outcome: "result" }, time: { format: "ISO8601", timezone: "UTC" }, durationUnit: "SECONDS", completedValues: ["completed"], assumeAllCompleted: false };
// The fixtures are dated in 2031, so Date is faked to 2031-01-07T12:00:00Z for this file (sessions are created after that, so they stay valid).
const NOW = new Date("2031-01-07T12:00:00Z");
const importBody = (mode: string, extra: Record<string, unknown> = {}, content = fixtureCsv) => ({ mode, format: "CSV", content, mapping, coverage: { start: "2031-01-01T00:00:00Z", end: "2031-01-07T12:00:00Z", gaps: [], deviceRefs: [] }, ...extra });

async function join(orgId: string, role: string, status = "ACTIVE") {
  const u = await makeStaff(database, { asStaff: false });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: u.id, role, status });
  return u;
}
const setFlag = (value: string | undefined, appEnv = "test") => {
  if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
  else process.env.ENABLE_PILOT_PORTAL = value;
  process.env.APP_ENV = appEnv;
};

beforeAll(async () => {
  database = await createMigratedDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  configureAppEnv(database);
  process.env.CREATIVE_STORAGE_MODE = "test";
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  inactive = await makeStaff(database, { active: false });
  sx = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
  wx = await insertBookingFixture(database.pool);
  other = await insertBookingFixture(database.pool);
  await makeBookingLive(database.pool, sx);
  await makeBookingLive(database.pool, wx);
  versionId = await insertApprovedVersion(database.pool, sx);
  owner = await join(sx.orgId, "ADVERTISER_ADMIN");
  viewer = await join(sx.orgId, "ADVERTISER_VIEWER");
  revoked = await join(sx.orgId, "ADVERTISER_ADMIN", "REVOKED");
  foreign = await join(other.orgId, "ADVERTISER_ADMIN");
  await createMapping(database.db as never, { userId: admin.id }, { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-1", placementId: sx.placementId });
  await createMapping(database.db as never, { userId: admin.id }, { kind: "CREATIVE", sourceSystem: "synthetic-cms", vendorCreativeId: "SYNTH-CREATIVE-A", creativeVersionId: versionId });
});
afterAll(async () => {
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "RATE_LIMIT_HMAC_SECRET"]) delete process.env[k];
  vi.useRealTimers();
  await closeAppDb();
  await database.drop();
});

/** Every route with a plausible request for the matrix tests. */
async function hitAll(cookie: string | undefined): Promise<Record<string, Response>> {
  const o = cookie ? { cookie } : {};
  const p = { id: ID };
  const b = (body: unknown) => ({ ...o, body });
  return {
    import: await callRoute(importRoute.POST, "POST", "/x", b(importBody("dry_run")), {}),
    batches: await callRoute(batchesRoute.GET, "GET", "/x", o),
    mappingsList: await callRoute(mappingsRoute.GET, "GET", "/x", o),
    mappingsCreate: await callRoute(mappingsRoute.POST, "POST", "/x", b({ kind: "DEVICE", sourceSystem: "s", deviceRef: "d", placementId: sx.placementId })),
    deactivate: await callRoute(deactivateRoute.POST, "POST", "/x", b({ kind: "DEVICE" }), p),
    bookingDelivery: await callRoute(bookingDeliveryRoute.GET, "GET", "/x", o, p),
    evidenceToken: await callRoute(evidenceTokenRoute.POST, "POST", "/x", b({ bookingLineId: wx.bookingLineId, mime: "image/png", sizeBytes: 10 }), { id: wx.bookingId }),
    evidence: await callRoute(evidenceRoute.POST, "POST", "/x", b({}), { id: wx.bookingId }),
    review: await callRoute(reviewRoute.POST, "POST", "/x", b({ decision: "ACCEPT", expectedVersion: 1 }), p),
    evidenceDownload: await callRoute(evidenceDownloadRoute.GET, "GET", "/x", o, p),
    testUpload: await callRoute(evidenceTestUploadRoute.PUT, "PUT", "/x?key=k", { ...o, rawBody: "x", headers: { authorization: "Bearer x" } }, p),
    draft: await callRoute(reportsRoute.POST, "POST", "/x", b({ periodStart: "2031-01-01", periodEnd: "2031-01-07" }), { id: sx.bookingId }),
    publish: await callRoute(publishRoute.POST, "POST", "/x", b({ expectedVersion: 1 }), p),
    portalList: await callRoute(portalReportsRoute.GET, "GET", "/x", o, { id: sx.bookingId }),
    portalDownload: await callRoute(portalDownloadRoute.GET, "GET", "/x?format=csv", o, { id: sx.bookingId, reportId: ID }),
  };
}
async function hitPortal(cookie: string): Promise<Record<string, Response>> {
  return {
    portalList: await callRoute(portalReportsRoute.GET, "GET", "/x", { cookie }, { id: sx.bookingId }),
    portalDownload: await callRoute(portalDownloadRoute.GET, "GET", "/x?format=csv", { cookie }, { id: sx.bookingId, reportId: ID }),
  };
}
const ADMIN_ROUTES = ["import", "batches", "mappingsList", "mappingsCreate", "deactivate", "bookingDelivery", "evidenceToken", "evidence", "review", "evidenceDownload", "draft", "publish"];
const PORTAL_ROUTES = ["portalList", "portalDownload"];

describe("flag off: every B9 route is a plain 404 with no side effects", () => {
  for (const [name, value, appEnv] of [["unset", undefined, "test"], ["false", "false", "test"], ["true in production (fails closed)", "true", "production"]] as const) {
    it(`404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      const previous = process.env.APP_ENV;
      setFlag(value, appEnv);
      try {
        const before = await snapshot();
        const windows = await count("rate_limit_window");
        for (const cookie of [admin.cookie, owner.cookie, undefined]) {
          for (const [route, r] of Object.entries(await hitAll(cookie))) {
            expect(r.status, route).toBe(404);
            expect(r.headers.get("cache-control"), route).toBe("private, no-store");
          }
        }
        expect(await snapshot()).toEqual(before);
        expect(await count("rate_limit_window")).toBe(windows);
      } finally {
        process.env.APP_ENV = previous;
        delete process.env.ENABLE_PILOT_PORTAL;
      }
    });
  }
});

describe("flag on: authentication and authorization matrix", () => {
  beforeAll(() => setFlag("true"));

  it("anonymous callers get 401 everywhere (the token-authorized test upload answers 401 itself)", async () => {
    for (const [route, r] of Object.entries(await hitAll(undefined))) expect(r.status, route).toBe(401);
  });
  it("admin routes: non-staff, inactive staff and portal members get 403 and change nothing", async () => {
    const before = await snapshot();
    for (const who of [nonStaff, inactive, owner, viewer]) {
      const all = await hitAll(who.cookie);
      for (const route of ADMIN_ROUTES) expect(all[route]!.status, `${route} for ${who.id}`).toBe(403);
    }
    expect(await snapshot()).toEqual(before);
  });
  it("portal routes: non-members, staff without membership, other organizations and revoked members get the same 404", async () => {
    const before = await snapshot();
    for (const who of [nonStaff, admin, foreign, revoked]) {
      const all = await hitPortal(who.cookie);
      for (const route of PORTAL_ROUTES) {
        expect(all[route]!.status, route).toBe(404);
        expect((await json(all[route]!)).error!.code).toBe("NOT_FOUND");
      }
    }
    expect(await snapshot()).toEqual(before);
  });
  it("untrusted origins, malformed JSON and oversize bodies are refused", async () => {
    const before = await snapshot();
    expect((await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, body: importBody("dry_run"), origin: "https://evil.example" })).status).toBe(403);
    expect((await callRoute(reportsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {}, origin: "https://evil.example" }, { id: sx.bookingId })).status).toBe(403);
    expect((await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, rawBody: "{nope" })).status).toBe(400);
    const big = await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, rawBody: JSON.stringify({ content: "x".repeat(2 * 1024 * 1024 + 70_000) }) });
    expect(big.status).toBe(413);
    expect((await callRoute(reportsRoute.POST, "POST", "/x", { cookie: admin.cookie, rawBody: JSON.stringify({ pad: "x".repeat(20_000) }) }, { id: sx.bookingId })).status).toBe(413);
    expect(await snapshot()).toEqual(before);
  });
  it("revoked staff are refused", async () => {
    const s = await makeStaff(database);
    await deactivate(database, s.id);
    expect((await callRoute(batchesRoute.GET, "GET", "/x", { cookie: s.cookie })).status).toBe(403);
  });
});

describe("end to end through the routes", () => {
  let reportId = "";
  let reportVersion = 0;

  it("wall evidence: upload token, token-authorized upload, record, staff download, review, and no portal access", async () => {
    const png = makePng(32, 24);
    const tr = await callRoute(evidenceTokenRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { bookingLineId: wx.bookingLineId, mime: "image/png", sizeBytes: png.length } }, { id: wx.bookingId });
    expect(tr.status).toBe(201);
    expect(tr.headers.get("cache-control")).toBe("private, no-store");
    const tok = (await json(tr)).data;
    expect((await callRoute(evidenceTestUploadRoute.PUT, "PUT", `/x?key=${encodeURIComponent(tok.storageKey)}`, { rawBody: "x" }, { id: tok.assetId })).status).toBe(401);
    const headers = new Headers({ authorization: `Bearer ${tok.token}`, "content-type": "application/octet-stream" });
    const put = await evidenceTestUploadRoute.PUT(new Request(`${ORIGIN}/x?key=${encodeURIComponent(tok.storageKey)}`, { method: "PUT", headers, body: new Uint8Array(png) }), { params: Promise.resolve({ id: tok.assetId }) });
    expect(put.status).toBe(204);
    const rec = await callRoute(evidenceRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { assetId: tok.assetId, bookingLineId: wx.bookingLineId, kind: "WALL_POSTED", capturedAt: "2031-01-02T08:00:00Z", locationVerificationMethod: "ON_SITE_VISIT", rightsAcknowledged: true } }, { id: wx.bookingId });
    expect(rec.status).toBe(201);
    const ev = (await json(rec)).data;
    expect(ev).toMatchObject({ status: "PENDING", statusLabel: "Pending review" });
    const dl = await callRoute(evidenceDownloadRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: ev.id });
    expect(dl.status).toBe(200);
    expect(dl.headers.get("content-type")).toBe("image/png");
    expect(dl.headers.get("x-content-type-options")).toBe("nosniff");
    expect(dl.headers.get("cache-control")).toBe("private, no-store");
    expect(dl.headers.get("content-disposition")).toMatch(/^attachment; filename="evidence-.+\.png"$/);
    expect(Buffer.from(await dl.arrayBuffer()).equals(png)).toBe(true);
    const rv = await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { decision: "ACCEPT", expectedVersion: ev.version } }, { id: ev.id });
    expect(rv.status).toBe(200);
    expect((await json(rv)).data.status).toBe("APPROVED");
    expect((await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { decision: "ACCEPT", expectedVersion: 1 } }, { id: ev.id })).status).toBe(409);
    expect((await callRoute(evidenceDownloadRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: ev.id })).status).toBe(403);
    const view = await json(await callRoute(bookingDeliveryRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: wx.bookingId }));
    expect(view.data.evidence).toHaveLength(1);
  });

  it("import: dry run writes nothing, apply needs its token, a rerun is a replay, and batches list", async () => {
    const before = await count("delivery_event");
    const dry = await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, body: importBody("dry_run") });
    expect(dry.status).toBe(200);
    const preview = (await json(dry)).data;
    expect(preview.rowsAccepted).toBeGreaterThan(0);
    expect(await count("delivery_event")).toBe(before);
    expect((await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, body: importBody("apply") })).status).toBe(422);
    const applied = await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, body: importBody("apply", { previewToken: preview.previewToken }) });
    expect(applied.status).toBe(200);
    const a = (await json(applied)).data;
    expect(a).toMatchObject({ mode: "apply", replayed: false, rowsInserted: 3, rowsDuplicate: 1, coverageRows: 1 });
    const again = (await json(await callRoute(importRoute.POST, "POST", "/x", { cookie: admin.cookie, body: importBody("apply", { previewToken: preview.previewToken }) }))).data;
    expect(again).toMatchObject({ replayed: true, batchId: a.batchId });
    expect(((await json(await callRoute(batchesRoute.GET, "GET", "/x", { cookie: admin.cookie }))).data as unknown[]).length).toBe(1);
  });

  it("mappings: create, list, deactivate", async () => {
    const created = await callRoute(mappingsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-5", placementId: sx.placementId } });
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id;
    const dup = await callRoute(mappingsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-5", placementId: sx.placementId } });
    expect(dup.status).toBe(422);
    expect((await callRoute(deactivateRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { kind: "DEVICE" } }, { id })).status).toBe(200);
    const list = (await json(await callRoute(mappingsRoute.GET, "GET", "/x", { cookie: admin.cookie }))).data;
    expect(list.devices.filter((d: { active: boolean }) => d.active).map((d: { deviceRef: string }) => d.deviceRef)).toEqual(["SYNTH-DEVICE-1"]);
  });

  it("report: draft, publish, then the member list and download; drafts stay invisible; foreign is 404", async () => {
    const dr = await callRoute(reportsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { periodStart: "2031-01-01", periodEnd: "2031-01-07", loopSeconds: 100, operatingWindows: [{ startDate: "2031-01-01", endDate: "2031-01-07", startTime: "08:00", endTime: "18:00" }] } }, { id: sx.bookingId });
    expect(dr.status).toBe(201);
    const draft = (await json(dr)).data;
    reportId = draft.id;
    reportVersion = draft.version;
    // The import above applied 3 validated plays with full declared coverage.
    expect(draft.snapshot.screen.completedPlays).toMatchObject({ status: "KNOWN", value: 3 });

    const emptyList = (await json(await callRoute(portalReportsRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: sx.bookingId }))).data;
    expect(emptyList).toMatchObject({ available: false, reports: [] });

    expect((await callRoute(publishRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: reportVersion + 1 } }, { id: reportId })).status).toBe(409);
    const pub = await callRoute(publishRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: reportVersion } }, { id: reportId });
    expect(pub.status).toBe(200);
    expect((await callRoute(publishRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: reportVersion + 1 } }, { id: reportId })).status).toBe(422);

    for (const who of [owner, viewer]) {
      const r = await callRoute(portalReportsRoute.GET, "GET", "/x", { cookie: who.cookie }, { id: sx.bookingId });
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      const list = (await json(r)).data;
      expect(list.reports).toHaveLength(1);
      expect(list.reports[0].snapshot.screen.completedPlays).toMatchObject({ status: "KNOWN", value: 3 });
    }
    expect((await callRoute(portalReportsRoute.GET, "GET", "/x", { cookie: foreign.cookie }, { id: sx.bookingId })).status).toBe(404);

    const csv = await callRoute(portalDownloadRoute.GET, "GET", "/x?format=csv", { cookie: viewer.cookie }, { id: sx.bookingId, reportId });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csv.headers.get("content-disposition")).toBe(`attachment; filename="delivery-report-${reportId}.csv"`);
    expect(csv.headers.get("x-content-type-options")).toBe("nosniff");
    expect(csv.headers.get("cache-control")).toBe("private, no-store");
    expect(await csv.text()).toContain("Completed plays (device log)");
    const html = await callRoute(portalDownloadRoute.GET, "GET", "/x?format=html", { cookie: owner.cookie }, { id: sx.bookingId, reportId });
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(html.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect((await callRoute(portalDownloadRoute.GET, "GET", "/x?format=pdf", { cookie: owner.cookie }, { id: sx.bookingId, reportId })).status).toBe(422);
    expect((await callRoute(portalDownloadRoute.GET, "GET", "/x?format=csv", { cookie: foreign.cookie }, { id: sx.bookingId, reportId })).status).toBe(404);
    expect((await callRoute(portalDownloadRoute.GET, "GET", "/x?format=csv", { cookie: owner.cookie }, { id: sx.bookingId, reportId: randomUUID() })).status).toBe(404);
  });
});

describe("storage mode off", () => {
  it("evidence upload is a typed 503 and the test upload route does not exist", async () => {
    setFlag("true");
    process.env.CREATIVE_STORAGE_MODE = "off";
    try {
      const before = await snapshot();
      const t = await callRoute(evidenceTokenRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { bookingLineId: wx.bookingLineId, mime: "image/png", sizeBytes: 10 } }, { id: wx.bookingId });
      expect(t.status).toBe(503);
      expect((await json(t)).error!.code).toBe("STORAGE_DISABLED");
      expect((await callRoute(evidenceTestUploadRoute.PUT, "PUT", "/x?key=k", { rawBody: "x", headers: { authorization: "Bearer x" } }, { id: ID })).status).toBe(404);
      expect((await snapshot()).file_asset).toBe(before.file_asset);
    } finally {
      process.env.CREATIVE_STORAGE_MODE = "test";
    }
  });
});

describe("rate limit", () => {
  it("limits imports to the export-grade budget (429 with Retry-After)", async () => {
    setFlag("true");
    const s = await makeStaff(database);
    const codes: number[] = [];
    let retry: string | null = null;
    for (let i = 0; i < 12; i++) {
      const r = await callRoute(importRoute.POST, "POST", "/x", { cookie: s.cookie, body: importBody("dry_run") });
      codes.push(r.status);
      if (r.status === 429) retry = r.headers.get("retry-after");
    }
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
    expect(Number(retry)).toBeGreaterThan(0);
  });
});
