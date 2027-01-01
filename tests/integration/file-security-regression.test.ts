import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, ORIGIN, type TestStaff } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { insertBookingFixture, insertRow, type BookingFixture } from "./helpers/release-b";
import { HTML_BYTES, makeJpeg, makePng, pngChunk, SVG_AS_PNG } from "../../src/modules/creatives/fixtures";
import { sha256Hex } from "../../src/modules/creatives/pure";
import { getCreativeRuntime } from "../../src/modules/creatives/runtime";
import { MAX_CREATIVE_IMAGE_BYTES } from "../../src/modules/creatives/types";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as tokenRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/upload-token/route";
import * as completeRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/complete/route";
import * as assetRoute from "../../src/app/api/v1/portal/assets/[id]/route";
import * as testUploadRoute from "../../src/app/api/v1/portal/assets/[id]/test-upload/route";
import * as staffDownloadRoute from "../../src/app/api/v1/admin/creatives/[id]/download/route";

/**
 * File security regression through the real routes and the test storage adapter: hostile and malformed uploads never become
 * downloadable, forged keys and tokens write nothing, the single-use token cannot overwrite an object, and the only way bytes
 * leave is the fixed-header download route. Complements the unit and service tests with the HTTP boundary.
 */
let database: TestDatabase;
let staff: TestStaff;
let owner: TestStaff;
let foreign: TestStaff;
let fx: BookingFixture;
let other: BookingFixture;
type Json = { data?: any; error?: { code: string }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const store = () => getCreativeRuntime()!.store;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true", CREATIVE_STORAGE_MODE: "test" });  // no limiter secret: this file makes many token requests on purpose (rate limits are tested in rate-limits.test.ts)
  staff = await makeStaff(database);
  fx = await insertBookingFixture(database.pool);
  other = await insertBookingFixture(database.pool);
  const join = async (org: string) => {
    const u = await makeStaff(database, { asStaff: false });
    await insertRow(database.pool, "membership", { organization_id: org, user_id: u.id, role: "ADVERTISER_ADMIN" });
    return u;
  };
  owner = await join(fx.orgId);
  foreign = await join(other.orgId);
  await q(`UPDATE booking SET status = 'CONFIRMED' WHERE id = ANY($1)`, [[fx.bookingId, other.bookingId]]).catch(() => undefined);
});
afterAll(async () => {
  vi.useRealTimers();
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

async function requestToken(cookie: string, bookingId: string, mime: string, sizeBytes: number): Promise<Response> {
  return callRoute(tokenRoute.POST, "POST", "/x", { cookie, body: { mime, sizeBytes, rightsAcknowledged: true } }, { id: bookingId });
}
async function put(assetId: string, key: string, token: string | undefined, bytes: Uint8Array): Promise<Response> {
  const headers = new Headers({ "content-type": "application/octet-stream" });
  if (token) headers.set("authorization", `Bearer ${token}`);
  requestHeaders.current = headers;
  return testUploadRoute.PUT(new Request(`${ORIGIN}/x?key=${encodeURIComponent(key)}`, { method: "PUT", headers, body: new Uint8Array(bytes) }), { params: Promise.resolve({ id: assetId }) });
}
const complete = (cookie: string, bookingId: string, assetId: string) => callRoute(completeRoute.POST, "POST", "/x", { cookie, body: { assetId, rightsAcknowledged: true } }, { id: bookingId });

/** Token, direct upload and completion for one file. */
async function upload(bytes: Buffer, declaredMime = "image/png", declaredSize = bytes.length) {
  const tr = await requestToken(owner.cookie, fx.bookingId, declaredMime, declaredSize);
  if (tr.status !== 201) return { tokenStatus: tr.status, tokenCode: (await json(tr)).error?.code } as const;
  const tok = (await json(tr)).data;
  const putRes = await put(tok.assetId, tok.storageKey, tok.token, bytes);
  const done = putRes.status === 204 ? await complete(owner.cookie, fx.bookingId, tok.assetId) : null;
  const asset = (await q(`SELECT status, scan_status FROM file_asset WHERE id = $1`, [tok.assetId])).rows[0] as { status: string; scan_status: string | null };
  const versions = (await q(`SELECT count(*)::int n FROM creative_version WHERE file_asset_id = $1`, [tok.assetId])).rows[0].n as number;
  return { tokenStatus: 201, tok, putStatus: putRes.status, doneStatus: done?.status ?? null, asset, versions } as const;
}

const png = makePng(64, 48);

describe("hostile and malformed content never becomes a downloadable creative", () => {
  const truncatedPng = png.subarray(0, png.length - 20);
  const truncatedJpeg = makeJpeg(10, 10).subarray(0, 12);
  const afterIend = Buffer.concat([png, Buffer.from("<script>alert(1)</script>")]);
  const textChunkHtml = makePng(64, 48, [pngChunk("tEXt", Buffer.from("Comment\0<html><script>alert(1)</script></html>", "latin1"))]);
  const cases: Array<[string, Buffer, string]> = [
    ["SVG with a PNG label", SVG_AS_PNG, "image/png"],
    ["HTML with a PNG label", HTML_BYTES, "image/png"],
    ["HTML with a JPEG label", HTML_BYTES, "image/jpeg"],
    ["PNG bytes declared as JPEG (spoofed type)", png, "image/jpeg"],
    ["JPEG bytes declared as PNG (spoofed type)", makeJpeg(10, 10), "image/png"],
    ["PNG with trailing script after IEND (polyglot)", afterIend, "image/png"],
    ["truncated PNG", truncatedPng, "image/png"],
    ["truncated JPEG", truncatedJpeg, "image/jpeg"],
    ["PNG with an executable header", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(100)]), "image/png"],
    ["PDF with a PNG label", Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj\n<<>>\nendobj\n"), "image/png"],
    ["PNG that is only a script in a text chunk after a valid header (kept out of the image allowlist)", Buffer.concat([textChunkHtml, Buffer.from("x")]), "image/png"],
  ];
  for (const [name, bytes, mime] of cases) {
    it(`${name}: refused, no version, asset not downloadable by owner or staff`, async () => {
      const before = (await q(`SELECT count(*)::int n FROM creative_version`)).rows[0].n as number;
      const r = await upload(bytes, mime);
      if (r.tokenStatus !== 201) {
        expect(r.tokenStatus).toBe(422);
        return;
      }
      expect(r.putStatus).toBe(204);
      expect(r.doneStatus).toBe(422);
      expect(r.asset!.status).toBe("REJECTED");
      expect(r.versions).toBe(0);
      expect((await q(`SELECT count(*)::int n FROM creative_version`)).rows[0].n).toBe(before);
      expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: r.tok.assetId })).status).toBe(404);
      // The rejected object is deleted from the store.
      expect(await store().head(r.tok.storageKey)).toBeNull();
    });
  }

  it("declared types that are never accepted are refused before a token exists: SVG, HTML, MP4, PDF, GIF, WebP, empty and garbage", async () => {
    for (const mime of ["image/svg+xml", "text/html", "video/mp4", "application/pdf", "image/gif", "image/webp", "", "../../etc/passwd"]) {
      const before = (await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n;
      const r = await requestToken(owner.cookie, fx.bookingId, mime, 100);
      expect([422, 400], `mime ${mime}`).toContain(r.status);
      expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n, `mime ${mime}`).toBe(before);
    }
  });

  it("zero-byte, negative, fractional, non-numeric and oversize declared sizes are refused with no asset row", async () => {
    const before = (await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n;
    for (const size of [0, -1, 1.5, MAX_CREATIVE_IMAGE_BYTES + 1, Number.MAX_SAFE_INTEGER, "10", null]) {
      const r = await callRoute(tokenRoute.POST, "POST", "/x", { cookie: owner.cookie, body: { mime: "image/png", sizeBytes: size, rightsAcknowledged: true } }, { id: fx.bookingId });
      expect(r.status, `size ${String(size)}`).toBe(422);
    }
    expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n).toBe(before);
  });

  it("a zero-byte or oversize body written to a valid upload target is refused", async () => {
    const tr = await requestToken(owner.cookie, fx.bookingId, "image/png", png.length);
    const tok = (await json(tr)).data;
    const big = await put(tok.assetId, tok.storageKey, tok.token, Buffer.alloc(MAX_CREATIVE_IMAGE_BYTES + 1));
    expect(big.status).toBe(413);
    const empty = await put(tok.assetId, tok.storageKey, tok.token, Buffer.alloc(0));
    // Either refused at the store or refused at completion; never a version.
    if (empty.status === 204) expect((await complete(owner.cookie, fx.bookingId, tok.assetId)).status).toBe(422);
    expect((await q(`SELECT count(*)::int n FROM creative_version WHERE file_asset_id = $1`, [tok.assetId])).rows[0].n).toBe(0);
  });

  it("a size that differs from the declared size is refused at completion", async () => {
    const r = await upload(png, "image/png", png.length + 5);
    if (r.tokenStatus !== 201) throw new Error("token expected");
    expect(r.doneStatus).toBe(422);
    expect(r.versions).toBe(0);
  });
});

describe("path, key and token forgery writes nothing", () => {
  it("wrong, traversal, foreign-asset and empty keys, a missing token and a garbled token are all 401 and leave the store empty", async () => {
    const tr = await requestToken(owner.cookie, fx.bookingId, "image/png", png.length);
    const tok = (await json(tr)).data;
    const other2 = await requestToken(foreign.cookie, other.bookingId, "image/png", png.length);
    const otherTok = (await json(other2)).data;
    for (const [label, key, token] of [
      ["traversal key", "cr/../../etc/passwd", tok.token],
      ["absolute key", "/etc/passwd", tok.token],
      ["foreign asset key", otherTok.storageKey, tok.token],
      ["empty key", "", tok.token],
      ["no token", tok.storageKey, undefined],
      ["garbled token", tok.storageKey, "not.a.token"],
      ["token of another asset", tok.storageKey, otherTok.token],
      ["token with a flipped signature", tok.storageKey, `${tok.token.slice(0, -2)}${tok.token.endsWith("A") ? "B" : "A"}x`],
    ] as const) {
      const r = await put(tok.assetId, key, token, png);
      expect(r.status, label).toBe(401);
    }
    expect(await store().head(tok.storageKey)).toBeNull();
    expect(await store().head("cr/../../etc/passwd")).toBeNull();
    // The legitimate write still works after all the forged attempts.
    expect((await put(tok.assetId, tok.storageKey, tok.token, png)).status).toBe(204);
  });

  it("a foreign organization can neither complete, nor download, nor request a token for this organization's records", async () => {
    const r = await upload(png);
    if (r.tokenStatus !== 201) throw new Error("token expected");
    expect((await complete(foreign.cookie, fx.bookingId, r.tok.assetId)).status).toBe(404);
    expect((await complete(foreign.cookie, other.bookingId, r.tok.assetId)).status).toBe(404);
    expect((await requestToken(foreign.cookie, fx.bookingId, "image/png", 10)).status).toBe(404);
    expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: foreign.cookie }, { id: r.tok.assetId })).status).toBe(404);
  });
});

describe("tokens are expiring and single use", () => {
  it("an expired token is refused and nothing is stored", async () => {
    const tr = await requestToken(owner.cookie, fx.bookingId, "image/png", png.length);
    const tok = (await json(tr)).data;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    try {
      expect((await put(tok.assetId, tok.storageKey, tok.token, png)).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
    expect(await store().head(tok.storageKey)).toBeNull();
    // Inside its lifetime the same token works.
    expect((await put(tok.assetId, tok.storageKey, tok.token, png)).status).toBe(204);
  });

  it("a reused token cannot overwrite the object, before or after completion, and a second completion is refused", async () => {
    const tr = await requestToken(owner.cookie, fx.bookingId, "image/png", png.length);
    const tok = (await json(tr)).data;
    expect((await put(tok.assetId, tok.storageKey, tok.token, png)).status).toBe(204);
    const evil = Buffer.from(SVG_AS_PNG);
    expect((await put(tok.assetId, tok.storageKey, tok.token, evil)).status).toBe(409);
    const done = await complete(owner.cookie, fx.bookingId, tok.assetId);
    expect(done.status).toBe(200);
    expect((await put(tok.assetId, tok.storageKey, tok.token, evil)).status).toBe(409);
    const again = await complete(owner.cookie, fx.bookingId, tok.assetId);
    expect([409, 422]).toContain(again.status);
    expect((await q(`SELECT count(*)::int n FROM creative_version WHERE file_asset_id = $1`, [tok.assetId])).rows[0].n).toBe(1);
    // The stored bytes are still the original file and the recorded hash still matches them.
    const stored = await store().read(tok.storageKey, MAX_CREATIVE_IMAGE_BYTES);
    expect(Buffer.from(stored!).equals(png)).toBe(true);
    expect((await q(`SELECT sha256 FROM creative_version WHERE file_asset_id = $1`, [tok.assetId])).rows[0].sha256).toBe(sha256Hex(png));
  });
});

describe("only verified bytes leave, and only through fixed headers", () => {
  it("UPLOADING, QUARANTINED, REJECTED and unscanned assets are 404 for the owner and for staff", async () => {
    const versions: string[] = [];
    for (const status of ["UPLOADING", "QUARANTINED", "REJECTED"]) {
      const asset = await insertRow(database.pool, "file_asset", { organization_id: fx.orgId, category: "CREATIVE", storage_key: `cr/${randomUUID()}`, mime: "image/png", size_bytes: png.length, sha256: sha256Hex(png), status, created_by: owner.id });
      expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: asset })).status, status).toBe(404);
      if (status === "QUARANTINED") {
        const v = await insertRow(database.pool, "creative_version", { booking_id: fx.bookingId, version_no: 50 + versions.length, file_asset_id: asset, sha256: sha256Hex(png), mime: "image/png", width_px: 64, height_px: 48, status: "QUARANTINED", uploaded_by: owner.id, rights_ack_at: new Date().toISOString() });
        versions.push(v);
        expect((await callRoute(staffDownloadRoute.GET, "GET", "/x", { cookie: staff.cookie }, { id: v })).status).toBe(404);
      }
    }
    // The database itself refuses to call bytes VERIFIED without a clean scan or override.
    await expect(q(`INSERT INTO file_asset (organization_id, category, storage_key, mime, size_bytes, sha256, status, created_by) VALUES ($1, 'CREATIVE', $2, 'image/png', 1, $3, 'VERIFIED', $4)`, [fx.orgId, `cr/${randomUUID()}`, sha256Hex(png), owner.id])).rejects.toBeTruthy();
  });

  it("a verified download has a fixed type, nosniff, attachment, sandboxing CSP, private no-store and a generated filename", async () => {
    const r = await upload(png);
    if (r.tokenStatus !== 201) throw new Error("token expected");
    expect(r.doneStatus).toBe(200);
    for (const query of ["", "?inline=0", "?inline=../../x", "?mime=text/html", "?filename=evil.html", "?download=1&type=image/svg+xml"]) {
      const res = await callRoute(assetRoute.GET, "GET", `/x${query}`, { cookie: owner.cookie }, { id: r.tok.assetId });
      expect(res.status, query).toBe(200);
      expect(res.headers.get("content-type"), query).toBe("image/png");
      expect(res.headers.get("x-content-type-options"), query).toBe("nosniff");
      expect(res.headers.get("cache-control"), query).toBe("private, no-store");
      expect(res.headers.get("content-disposition"), query).toBe(`attachment; filename="creative-${r.tok.assetId}.png"`);
      expect(res.headers.get("content-security-policy"), query).toContain("sandbox");
      expect(res.headers.get("cross-origin-resource-policy"), query).toBe("same-origin");
      expect(Buffer.from(await res.arrayBuffer()).equals(png), query).toBe(true);
    }
    const inline = await callRoute(assetRoute.GET, "GET", "/x?inline=1", { cookie: owner.cookie }, { id: r.tok.assetId });
    expect(inline.headers.get("content-disposition")).toMatch(/^inline; filename="creative-[0-9a-f-]+\.png"$/);
    expect(inline.headers.get("content-type")).toBe("image/png");
  });

  it("the stored mime and hash come from inspection, never from what the client declared", async () => {
    const jpeg = makeJpeg(30, 20);
    const r = await upload(jpeg, "image/jpeg");
    if (r.tokenStatus !== 201) throw new Error("token expected");
    expect(r.doneStatus).toBe(200);
    const row = (await q(`SELECT mime, sha256 FROM creative_version WHERE file_asset_id = $1`, [r.tok.assetId])).rows[0];
    expect(row).toMatchObject({ mime: "image/jpeg", sha256: sha256Hex(jpeg) });
    const res = await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: r.tok.assetId });
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("content-disposition")).toContain(".jpg");
  });
});
