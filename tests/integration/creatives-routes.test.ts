import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, deactivate, makeStaff, ORIGIN, type TestStaff } from "./helpers/admin";
import { insertBookingFixture, insertRow, type BookingFixture } from "./helpers/release-b";
import { makePng } from "../../src/modules/creatives/fixtures";
import { sha256Hex } from "../../src/modules/creatives/pure";
import { getCreativeRuntime } from "../../src/modules/creatives/runtime";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as tokenRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/upload-token/route";
import * as completeRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/complete/route";
import * as assetRoute from "../../src/app/api/v1/portal/assets/[id]/route";
import * as testUploadRoute from "../../src/app/api/v1/portal/assets/[id]/test-upload/route";
import * as listRoute from "../../src/app/api/v1/admin/creatives/route";
import * as reviewRoute from "../../src/app/api/v1/admin/creatives/[id]/review/route";
import * as overrideRoute from "../../src/app/api/v1/admin/creatives/[id]/scan-override/route";
import * as downloadRoute from "../../src/app/api/v1/admin/creatives/[id]/download/route";
import * as purgeRoute from "../../src/app/api/v1/admin/creatives/purge/route";
import * as cron from "../../src/app/api/cron/purge-creatives/route";

let database: TestDatabase;
let admin: TestStaff;
let nonStaff: TestStaff;
let owner: TestStaff;
let viewer: TestStaff;
let foreign: TestStaff;
let revoked: TestStaff;
let inactiveStaff: TestStaff;
let fx: BookingFixture;
let other: BookingFixture;
const CRON_SECRET = "c".repeat(40);
const ID = randomUUID();
type Json = { data?: any; error?: { code: string; fields?: Record<string, string> }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
const tables = ["file_asset", "creative_version", "audit_event", "rate_limit_window"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)])));
const setMode = (mode: string) => (process.env.CREATIVE_STORAGE_MODE = mode);

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  // getEnv() parses process.env once per process: set the cron secret before the first request.
  process.env.CRON_SECRET = CRON_SECRET;
  process.env.CREATIVE_STORAGE_MODE = "test";
  admin = await makeStaff(database);
  nonStaff = await makeStaff(database, { asStaff: false });
  inactiveStaff = await makeStaff(database, { active: false });
  fx = await insertBookingFixture(database.pool);
  other = await insertBookingFixture(database.pool);
  const join = async (org: string, role: string, status = "ACTIVE") => {
    const u = await makeStaff(database, { asStaff: false });
    await insertRow(database.pool, "membership", { organization_id: org, user_id: u.id, role, status });
    return u;
  };
  owner = await join(fx.orgId, "ADVERTISER_ADMIN");
  viewer = await join(fx.orgId, "ADVERTISER_VIEWER");
  revoked = await join(fx.orgId, "ADVERTISER_ADMIN", "REVOKED");
  foreign = await join(other.orgId, "ADVERTISER_ADMIN");
});
afterAll(async () => {
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "CRON_SECRET"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

const setFlag = (value: string | undefined, appEnv = "test") => {
  if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
  else process.env.ENABLE_PILOT_PORTAL = value;
  process.env.APP_ENV = appEnv;
};

const tokenBody = { mime: "image/png", sizeBytes: 100, rightsAcknowledged: true };

/** Every route with a syntactically plausible request, for matrix tests. */
async function hitAll(cookie: string | undefined): Promise<Record<string, Response>> {
  const o = cookie ? { cookie } : {};
  const p = { id: ID };
  return {
    token: await callRoute(tokenRoute.POST, "POST", "/x", { ...o, body: tokenBody }, p),
    complete: await callRoute(completeRoute.POST, "POST", "/x", { ...o, body: { assetId: ID, rightsAcknowledged: true } }, p),
    asset: await callRoute(assetRoute.GET, "GET", "/x", o, p),
    testUpload: await callRoute(testUploadRoute.PUT, "PUT", "/x?key=k", { ...o, rawBody: "x", headers: { authorization: "Bearer x" } }, p),
    list: await callRoute(listRoute.GET, "GET", "/x", o),
    review: await callRoute(reviewRoute.POST, "POST", "/x", { ...o, body: { decision: "REJECT", expectedVersion: 1, reason: "x" } }, p),
    override: await callRoute(overrideRoute.POST, "POST", "/x", { ...o, body: { expectedVersion: 1, reason: "x" } }, p),
    download: await callRoute(downloadRoute.GET, "GET", "/x", o, p),
    purge: await callRoute(purgeRoute.POST, "POST", "/x", { ...o, body: {} }),
  };
}

describe("flag off: every creative route is a plain 404 with no side effects", () => {
  for (const [name, value, appEnv] of [["unset", undefined, "test"], ["false", "false", "test"], ["true in production (fails closed)", "true", "production"]] as const) {
    it(`404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      const previous = process.env.APP_ENV;
      setFlag(value, appEnv);
      try {
        const before = await snapshot();
        for (const cookie of [admin.cookie, owner.cookie, undefined]) {
          for (const [route, r] of Object.entries(await hitAll(cookie))) {
            expect(r.status, route).toBe(404);
            expect(r.headers.get("cache-control"), route).toBe("private, no-store");
          }
        }
        const c = await cron.GET(new Request("http://localhost:3000/api/cron/purge-creatives", { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
        expect(c.status).toBe(404);
        expect(await snapshot()).toEqual(before);
      } finally {
        process.env.APP_ENV = previous;
        delete process.env.ENABLE_PILOT_PORTAL;
      }
    });
  }
});

describe("flag on: authorization matrix", () => {
  beforeAll(() => setFlag("true"));

  it("anonymous callers get 401 on every route", async () => {
    for (const [route, r] of Object.entries(await hitAll(undefined))) {
      // The token-authorized test upload route answers 401 itself; all others are session routes.
      expect(r.status, route).toBe(401);
    }
  });

  it("portal routes: a non-member, staff without membership, a member of another organization and a revoked member see 404 and change nothing", async () => {
    const before = await snapshot();
    for (const who of [nonStaff, admin, foreign, revoked]) {
      const o = { cookie: who.cookie };
      const rs = [
        await callRoute(tokenRoute.POST, "POST", "/x", { ...o, body: tokenBody }, { id: fx.bookingId }),
        await callRoute(completeRoute.POST, "POST", "/x", { ...o, body: { assetId: ID, rightsAcknowledged: true } }, { id: fx.bookingId }),
      ];
      for (const r of rs) {
        expect(r.status).toBe(404);
        expect((await json(r)).error!.code).toBe("NOT_FOUND");
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it("admin routes: non-staff, inactive staff and portal members get 403 and change nothing", async () => {
    const before = await snapshot();
    for (const who of [nonStaff, inactiveStaff, owner]) {
      const all = await hitAll(who.cookie);
      for (const route of ["list", "review", "override", "download", "purge"]) expect(all[route]!.status, route).toBe(403);
    }
    expect(await snapshot()).toEqual(before);
  });

  it("viewers are denied the upload endpoints (403) and untrusted origins are refused on mutations", async () => {
    expect((await callRoute(tokenRoute.POST, "POST", "/x", { cookie: viewer.cookie, body: tokenBody }, { id: fx.bookingId })).status).toBe(403);
    expect((await callRoute(tokenRoute.POST, "POST", "/x", { cookie: owner.cookie, body: tokenBody, origin: "https://evil.example" }, { id: fx.bookingId })).status).toBe(403);
    expect((await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {}, origin: "https://evil.example" }, { id: ID })).status).toBe(403);
    expect((await callRoute(tokenRoute.POST, "POST", "/x", { cookie: owner.cookie, rawBody: "{nope" }, { id: fx.bookingId })).status).toBe(400);
  });

  it("revoked staff are refused", async () => {
    const staffUser = await makeStaff(database);
    await deactivate(database, staffUser.id);
    expect((await callRoute(listRoute.GET, "GET", "/x", { cookie: staffUser.cookie })).status).toBe(403);
  });
});

describe("storage mode off: typed 503, no side effects", () => {
  it("returns STORAGE_DISABLED for upload, completion and download, and 404 for the test upload", async () => {
    setFlag("true");
    setMode("off");
    try {
      const before = await snapshot();
      const t = await callRoute(tokenRoute.POST, "POST", "/x", { cookie: owner.cookie, body: tokenBody }, { id: fx.bookingId });
      expect(t.status).toBe(503);
      expect((await json(t)).error!.code).toBe("STORAGE_DISABLED");
      expect((await callRoute(completeRoute.POST, "POST", "/x", { cookie: owner.cookie, body: { assetId: ID, rightsAcknowledged: true } }, { id: fx.bookingId })).status).toBe(503);
      expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: ID })).status).toBe(404);
      expect((await callRoute(testUploadRoute.PUT, "PUT", "/x?key=k", { rawBody: "x", headers: { authorization: "Bearer x" } }, { id: ID })).status).toBe(404);
      expect((await callRoute(purgeRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} })).status).toBe(503);
      const c = await cron.GET(new Request("http://localhost:3000/x", { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
      expect(c.status).toBe(200);
      expect(await c.json()).toEqual({ purged: 0, more: false });
      expect(await snapshot()).toEqual(before);
    } finally {
      setMode("test");
    }
  });

  it("the test adapter cannot be selected in production or preview", () => {
    for (const appEnv of ["production", "preview"]) {
      const previous = process.env.APP_ENV;
      process.env.APP_ENV = appEnv;
      try {
        expect(getCreativeRuntime()).toBeNull();
      } finally {
        process.env.APP_ENV = previous;
      }
    }
  });
});

describe("end to end through the routes", () => {
  const png = makePng(64, 48);
  let assetId = "";
  let versionId = "";
  let version = 0;

  it("token, direct upload with the token, completion, staff review, secure download, B5 gate", async () => {
    setFlag("true");
    const tr = await callRoute(tokenRoute.POST, "POST", "/x", { cookie: owner.cookie, body: { ...tokenBody, sizeBytes: png.length } }, { id: fx.bookingId });
    expect(tr.status).toBe(201);
    expect(tr.headers.get("cache-control")).toBe("private, no-store");
    const tok = (await json(tr)).data;
    assetId = tok.assetId;
    // Direct upload to the (test) store with the scoped token only: no session cookie.
    const noToken = await callRoute(testUploadRoute.PUT, "PUT", `/x?key=${encodeURIComponent(tok.storageKey)}`, { rawBody: png.toString("latin1") }, { id: assetId });
    expect(noToken.status).toBe(401);
    const wrongKey = await callRoute(testUploadRoute.PUT, "PUT", `/x?key=cr/other`, { rawBody: png.toString("latin1"), headers: { authorization: `Bearer ${tok.token}` } }, { id: assetId });
    expect(wrongKey.status).toBe(401);
    // Not downloadable while UPLOADING.
    expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: assetId })).status).toBe(404);
    // The raw body must be binary-safe: send as Uint8Array through a Request.
    const headers = new Headers({ authorization: `Bearer ${tok.token}`, "content-type": "application/octet-stream" });
    const { requestHeaders } = await import("./helpers/request-context");
    requestHeaders.current = headers;
    const put = await testUploadRoute.PUT(new Request(`${ORIGIN}/x?key=${encodeURIComponent(tok.storageKey)}`, { method: "PUT", headers, body: new Uint8Array(png) }), { params: Promise.resolve({ id: assetId }) });
    expect(put.status).toBe(204);

    // Another organization cannot complete it (404); the owner can.
    expect((await callRoute(completeRoute.POST, "POST", "/x", { cookie: foreign.cookie, body: { assetId, rightsAcknowledged: true } }, { id: other.bookingId })).status).toBe(404);
    const done = await callRoute(completeRoute.POST, "POST", "/x", { cookie: owner.cookie, body: { assetId, rightsAcknowledged: true } }, { id: fx.bookingId });
    expect(done.status).toBe(200);
    const v = (await json(done)).data;
    expect(v).toMatchObject({ status: "IN_REVIEW", assetStatus: "VERIFIED", scanStatus: "CLEAN", widthPx: 64, heightPx: 48 });
    expect(v.sha256).toBe(sha256Hex(png));
    versionId = v.id;
    version = v.version;

    // Download: owner and viewer, fixed headers. Foreign org: 404 JSON, no bytes.
    for (const who of [owner, viewer]) {
      const r = await callRoute(assetRoute.GET, "GET", "/x", { cookie: who.cookie }, { id: assetId });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("image/png");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      expect(r.headers.get("content-disposition")).toBe(`attachment; filename="creative-${assetId}.png"`);
      expect(r.headers.get("content-security-policy")).toContain("sandbox");
      expect(Buffer.from(await r.arrayBuffer()).equals(png)).toBe(true);
    }
    const inline = await callRoute(assetRoute.GET, "GET", "/x?inline=1", { cookie: owner.cookie }, { id: assetId });
    expect(inline.headers.get("content-disposition")).toMatch(/^inline;/);
    const denied = await callRoute(assetRoute.GET, "GET", "/x", { cookie: foreign.cookie }, { id: assetId });
    expect(denied.status).toBe(404);
    expect(denied.headers.get("content-type")).toMatch(/json/);
    expect((await json(denied)).error!.code).toBe("NOT_FOUND");
    const staffDl = await callRoute(downloadRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: versionId });
    expect(staffDl.status).toBe(200);
    expect(staffDl.headers.get("x-content-type-options")).toBe("nosniff");

    // Staff queue shows it, review needs the right body, then approves.
    const list = await json(await callRoute(listRoute.GET, "GET", "/x?status=IN_REVIEW", { cookie: admin.cookie }));
    expect(list.data.items.map((i: { id: string }) => i.id)).toContain(versionId);
    expect((await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { decision: "APPROVE", expectedVersion: version } }, { id: versionId })).status).toBe(422);
    expect((await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { decision: "APPROVE", expectedVersion: 99, regulatoryClearanceRef: "NOT_APPLICABLE" } }, { id: versionId })).status).toBe(409);
    const ok = await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { decision: "APPROVE", expectedVersion: version, regulatoryClearanceRef: "NOT_APPLICABLE" } }, { id: versionId });
    expect(ok.status).toBe(200);
    expect((await json(ok)).data.status).toBe("APPROVED");
    const { creativeApprovedForBooking } = await import("../../src/modules/bookings/ports");
    expect(await creativeApprovedForBooking(database.db as never, fx.bookingId, "test")).toMatchObject({ approved: true, source: "MODULE" });
  });

  it("an unscanned upload (scanner not configured) stays quarantined and is released only by an audited override", async () => {
    // The test adapter scans with the EICAR-aware test scanner, so quarantine is reached by inserting the state the service produces for NOT_CONFIGURED.
    const asset = await insertRow(database.pool, "file_asset", { organization_id: fx.orgId, category: "CREATIVE", storage_key: `cr/${randomUUID()}`, mime: "image/png", size_bytes: png.length, sha256: sha256Hex(png), status: "QUARANTINED", created_by: owner.id });
    const v = await insertRow(database.pool, "creative_version", { booking_id: fx.bookingId, version_no: 9, file_asset_id: asset, sha256: sha256Hex(png), mime: "image/png", width_px: 64, height_px: 48, status: "QUARANTINED", uploaded_by: owner.id, rights_ack_at: new Date().toISOString() });
    expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: asset })).status).toBe(404);
    expect((await callRoute(downloadRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: v })).status).toBe(404);
    expect((await callRoute(reviewRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { decision: "REJECT", expectedVersion: 1, reason: "SYNTHETIC" } }, { id: v })).status).toBe(422);
    expect((await callRoute(overrideRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1 } }, { id: v })).status).toBe(422);
    // The object is not in the store, so the hash check refuses the override too (nothing is released on bytes that cannot be verified).
    const r = await callRoute(overrideRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1, reason: "SYNTHETIC scanner unavailable" } }, { id: v });
    expect(r.status).toBe(422);
    expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [asset])).rows[0].status).toBe("QUARANTINED");
  });

  it("purge route and cron: bounded counts only, 401 for a wrong bearer", async () => {
    const stale = await insertRow(database.pool, "file_asset", { organization_id: fx.orgId, category: "CREATIVE", storage_key: `cr/${randomUUID()}`, mime: "image/png", size_bytes: 10, status: "REJECTED", created_by: owner.id, retention_until: "2000-01-01T00:00:00Z" });
    const req = (auth?: string) => new Request("http://localhost:3000/api/cron/purge-creatives", { headers: auth ? { authorization: auth } : {} });
    for (const auth of [undefined, "Bearer wrong", `Basic ${CRON_SECRET}`, "Bearer "]) expect((await cron.GET(req(auth))).status, String(auth)).toBe(401);
    const ok = await cron.GET(req(`Bearer ${CRON_SECRET}`));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toEqual({ purged: 1, more: false });
    expect((await q(`SELECT count(*)::int n FROM file_asset WHERE id = $1`, [stale])).rows[0].n).toBe(0);
    const again = await json(await callRoute(purgeRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }));
    expect(again.data).toEqual({ purged: 0, more: false });
    expect((await callRoute(purgeRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { limit: 1000 } })).status).toBe(422);
    expect(cron.runtime).toBe("nodejs");
  });

  it("audit rows written by the flow carry no tokens, keys, hashes of content or personal data", async () => {
    const rows = (await q(`SELECT action, metadata FROM audit_event WHERE action LIKE 'CREATIVE_%'`)).rows;
    expect(rows.length).toBeGreaterThan(3);
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/@|Bearer|token|storage_key|cr\//i);
    expect(text).not.toContain(sha256Hex(png));
  });
});
