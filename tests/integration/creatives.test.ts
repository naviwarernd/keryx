import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminError } from "../../src/modules/admin/errors";
import * as ops from "../../src/modules/bookings/operations";
import { creativeApprovedForBooking } from "../../src/modules/bookings/ports";
import { EICAR_TEST_STRING, notConfiguredScanner, testScanner } from "../../src/modules/creatives/scanner";
import { MemoryMediaStore } from "../../src/modules/creatives/storage";
import * as svc from "../../src/modules/creatives/service";
import type { CreativeRuntime } from "../../src/modules/creatives/runtime";
import { HTML_BYTES, makeJpeg, makePng, pngChunk, SVG_AS_PNG } from "../../src/modules/creatives/fixtures";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { configureAppEnv, closeAppDb, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { expectPgError, PG } from "./helpers/fixtures";
import { acceptQuote, insertBookingFixture, insertQuote, insertQuoteLine, insertRow, LINE_AMOUNTS, type BookingFixture } from "./helpers/release-b";

/**
 * B6: creative upload, quarantine, scan gate, review, download, purge and the B5 gate, on real PostgreSQL with the in-memory test store.
 * The store and scanner are injected, so these tests do not depend on environment variables except where the B5 gate reads the mode.
 */
let database: TestDatabase;
let admin: TestStaff;
let otherAdmin: TestStaff;
let fx: BookingFixture;
let owner: TestStaff;
let viewer: TestStaff;
let stranger: TestStaff;
let staffNotMember: TestStaff;
let revokedMember: TestStaff;
let foreignOrgId: string;
let foreignBookingId: string;
let foreignOwner: TestStaff;
const store = new MemoryMediaStore("s".repeat(40));
const rt: CreativeRuntime = { store, scanner: testScanner };
const rtNoScan: CreativeRuntime = { store, scanner: notConfiguredScanner };
const config = { retentionDays: 7, uploadTokenTtlSeconds: 600 };
const db = () => database.db as never;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const claim = (u: TestStaff, orgId = fx.orgId) => ({ userId: u.id, organizationId: orgId });
const T0 = new Date("2031-06-01T10:00:00Z");
const deps = (runtime: CreativeRuntime | null = rt, now = T0) => ({ runtime, config, now });

async function errOf(p: Promise<unknown>): Promise<AdminError> {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected an AdminError");
}

async function join(orgId: string, role: string, status = "ACTIVE") {
  const u = await makeStaff(database, { asStaff: false });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: u.id, role, status });
  return u;
}

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
  otherAdmin = await makeStaff(database);
  fx = await insertBookingFixture(database.pool);
  owner = await join(fx.orgId, "ADVERTISER_ADMIN");
  viewer = await join(fx.orgId, "ADVERTISER_VIEWER");
  revokedMember = await join(fx.orgId, "ADVERTISER_ADMIN", "REVOKED");
  stranger = await makeStaff(database, { asStaff: false });
  staffNotMember = await makeStaff(database);
  const other = await insertBookingFixture(database.pool);
  foreignOrgId = other.orgId;
  foreignBookingId = other.bookingId;
  foreignOwner = await join(foreignOrgId, "ADVERTISER_ADMIN");
});
afterAll(async () => {
  delete process.env.CREATIVE_STORAGE_MODE;
  await closeAppDb();
  await database.drop();
});

const body = { mime: "image/png", sizeBytes: 100, rightsAcknowledged: true };

/** Token, direct upload, completion. Returns the DTO of the new version. */
async function upload(bytes: Buffer, o: { user?: TestStaff; booking?: BookingFixture; runtime?: CreativeRuntime; mime?: string; line?: string } = {}) {
  const user = o.user ?? owner;
  const b = o.booking ?? fx;
  const runtime = o.runtime ?? rt;
  const t = await svc.requestUploadToken(db(), claim(user, b.orgId), b.bookingId, { mime: o.mime ?? "image/png", sizeBytes: bytes.length, rightsAcknowledged: true, ...(o.line ? { bookingLineId: o.line } : {}) }, {}, deps(runtime));
  const up = store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: b.orgId, storageKey: t.storageKey, bytes, now: T0 });
  expect(up.ok).toBe(true);
  const dto = await svc.completeUpload(db(), claim(user, b.orgId), b.bookingId, { assetId: t.assetId, rightsAcknowledged: true, ...(o.line ? { bookingLineId: o.line } : {}) }, {}, deps(runtime));
  return { dto, t };
}

describe("upload token authorization and validation", () => {
  it("issues a scoped token for an own, uploadable booking and writes an UPLOADING asset with an opaque key", async () => {
    const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, body, { requestId: "req_t" }, deps());
    expect(t.maxBytes).toBe(10 * 1024 * 1024);
    expect(t.expiresAt.getTime() - T0.getTime()).toBe(600_000);
    expect(t.storageKey).toMatch(/^cr\/[A-Za-z0-9_-]{20,}$/);
    expect(t.storageKey).not.toContain(fx.orgId);
    const a = (await q(`SELECT status, category, organization_id, retention_until, scan_status, mime FROM file_asset WHERE id = $1`, [t.assetId])).rows[0];
    expect(a).toMatchObject({ status: "UPLOADING", category: "CREATIVE", organization_id: fx.orgId, scan_status: "NOT_SCANNED", mime: "image/png" });
    expect(new Date(a.retention_until).getTime()).toBe(T0.getTime() + 7 * 86_400_000);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'CREATIVE_UPLOAD_REQUESTED'`, [t.assetId])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(t.token);
  });

  it("denies a viewer (403), and treats staff without membership, strangers, other organizations and revoked members as not found (404) with no rows written", async () => {
    const before = (await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n;
    expect((await errOf(svc.requestUploadToken(db(), claim(viewer), fx.bookingId, body, {}, deps()))).code).toBe("FORBIDDEN");
    for (const [who, org] of [[staffNotMember, fx.orgId], [stranger, fx.orgId], [revokedMember, fx.orgId], [owner, foreignOrgId], [foreignOwner, fx.orgId]] as const) {
      expect((await errOf(svc.requestUploadToken(db(), claim(who, org), fx.bookingId, body, {}, deps()))).code).toBe("NOT_FOUND");
    }
    // Own organization claim but a booking of another organization.
    expect((await errOf(svc.requestUploadToken(db(), claim(owner), foreignBookingId, body, {}, deps()))).code).toBe("NOT_FOUND");
    expect((await errOf(svc.requestUploadToken(db(), claim(owner), "not-a-uuid", body, {}, deps()))).code).toBe("NOT_FOUND");
    expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n).toBe(before);
  });

  it("returns the typed STORAGE_DISABLED (503) when storage is off, and writes nothing", async () => {
    const before = (await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n;
    const e = await errOf(svc.requestUploadToken(db(), claim(owner), fx.bookingId, body, {}, deps(null)));
    expect(e.code).toBe("STORAGE_DISABLED");
    expect(e.status).toBe(503);
    expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n).toBe(before);
  });

  it("refuses MP4, SVG, oversize, unknown types, extra keys and a missing rights acknowledgement", async () => {
    for (const bad of [
      { ...body, mime: "video/mp4" },
      { ...body, mime: "image/svg+xml" },
      { ...body, mime: "text/html" },
      { ...body, sizeBytes: 10 * 1024 * 1024 + 1 },
      { ...body, sizeBytes: 0 },
      { ...body, rightsAcknowledged: false },
      { ...body, filename: "evil.png" },
      { ...body, storageKey: "chosen" },
    ]) {
      expect((await errOf(svc.requestUploadToken(db(), claim(owner), fx.bookingId, bad, {}, deps()))).code).toBe("VALIDATION_ERROR");
    }
  });

  it("refuses cancelled and completed bookings and a line of another booking", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    expect((await errOf(svc.requestUploadToken(db(), claim(m, b.orgId), b.bookingId, { ...body, bookingLineId: fx.bookingLineId }, {}, deps()))).code).toBe("NOT_FOUND");
    await insertRow(database.pool, "booking_cancellation", { booking_id: b.bookingId, reason: "SYNTHETIC", financial_handling: "NO_REFUND_DUE", release_from: "2031-01-02", released_reservations: 0, kept_reservations: 0, cancelled_by: admin.id });
    await q(`UPDATE booking SET status = 'CANCELLED', cancelled_at = now(), cancellation_effective_at = now(), cancellation_reason = 'SYNTHETIC' WHERE id = $1`, [b.bookingId]);
    expect((await errOf(svc.requestUploadToken(db(), claim(m, b.orgId), b.bookingId, body, {}, deps()))).code).toBe("INVALID_TRANSITION");
    const c = await insertBookingFixture(database.pool);
    const cm = await join(c.orgId, "ADVERTISER_ADMIN");
    // The state machine guards are exercised in the B5 tests; here only the resulting COMPLETED status matters.
    await q(`ALTER TABLE booking DISABLE TRIGGER USER`);
    await q(`UPDATE booking SET status = 'COMPLETED' WHERE id = $1`, [c.bookingId]);
    await q(`ALTER TABLE booking ENABLE TRIGGER USER`);
    expect((await errOf(svc.requestUploadToken(db(), claim(cm, c.orgId), c.bookingId, body, {}, deps()))).code).toBe("INVALID_TRANSITION");
  });
});

describe("completion: inspection, scan and quarantine", () => {
  it("verifies a valid PNG: UPLOADING to VERIFIED with a recorded hash, real dimensions, rights ack and an IN_REVIEW version", async () => {
    const png = makePng(40, 30);
    const { dto } = await upload(png);
    expect(dto).toMatchObject({ status: "IN_REVIEW", assetStatus: "VERIFIED", scanStatus: "CLEAN", scanOverridden: false, mime: "image/png", widthPx: 40, heightPx: 30, versionNo: 1 });
    expect(dto.rightsAckAt).not.toBeNull();
    const v = (await q(`SELECT sha256, rights_ack_text_version FROM creative_version WHERE id = $1`, [dto.id])).rows[0];
    const { sha256Hex } = await import("../../src/modules/creatives/pure");
    expect(v.sha256).toBe(sha256Hex(png));
    expect(v.rights_ack_text_version).toBeTruthy();
    // Completion is single-use (ADR 0014): a second complete is rejected and creates no second version.
    const again = await errOf(svc.completeUpload(db(), claim(owner), fx.bookingId, { assetId: dto.fileAssetId, rightsAcknowledged: true }, {}, deps()));
    expect(again.code).toBe("INVALID_TRANSITION");
    expect((await q(`SELECT count(*)::int n FROM creative_version WHERE file_asset_id = $1`, [dto.fileAssetId])).rows[0].n).toBe(1);
  });

  it("a reused upload token cannot overwrite the stored object, before or after completion, and the version hash stays valid", async () => {
    const png = makePng(12, 12);
    const { dto, t } = await upload(png);
    const evil = makePng(50, 50);
    const reuse = store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes: evil, now: T0 });
    expect(reuse).toEqual({ ok: false, reason: "ALREADY_UPLOADED" });
    const { sha256Hex } = await import("../../src/modules/creatives/pure");
    expect(sha256Hex(Buffer.from((await store.read(t.storageKey, 10 * 1024 * 1024))!))).toBe(sha256Hex(png));
    expect((await q(`SELECT sha256 FROM creative_version WHERE id = $1`, [dto.id])).rows[0].sha256).toBe(sha256Hex(png));
  });

  it("accepts a JPEG and numbers versions per scope; a newer upload supersedes an older IN_REVIEW version", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const first = (await upload(makeJpeg(8, 6), { user: m, booking: b, mime: "image/jpeg" })).dto;
    const second = (await upload(makePng(8, 6), { user: m, booking: b })).dto;
    expect([first.versionNo, second.versionNo]).toEqual([1, 2]);
    expect((await q(`SELECT status FROM creative_version WHERE id = $1`, [first.id])).rows[0].status).toBe("SUPERSEDED");
    // A line-scoped upload has its own numbering.
    const line = (await upload(makePng(8, 6), { user: m, booking: b, line: b.bookingLineId })).dto;
    expect(line.versionNo).toBe(1);
  });

  it("rejects spoofed, malformed and wrong-size content: asset REJECTED, object deleted, no version, audit without bytes", async () => {
    const cases: Array<[string, Buffer, string?]> = [
      ["svg as png", SVG_AS_PNG],
      ["html", HTML_BYTES],
      ["jpeg declared as png", makeJpeg(8, 6)],
      ["truncated png", makePng(8, 6).subarray(0, 40)],
      ["oversize dimensions", makePng(20_000, 20_000)],
      ["zero bytes", Buffer.alloc(0)],
    ];
    for (const [name, bytes] of cases) {
      const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, { mime: "image/png", sizeBytes: Math.max(bytes.length, 1), rightsAcknowledged: true }, {}, deps());
      if (bytes.length) store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes, now: T0 });
      const e = await errOf(svc.completeUpload(db(), claim(owner), fx.bookingId, { assetId: t.assetId, rightsAcknowledged: true }, {}, deps()));
      if (!bytes.length) {
        expect(e.fields?.file, name).toMatch(/No uploaded file/);
        expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [t.assetId])).rows[0].status).toBe("UPLOADING");
        continue;
      }
      expect(e.code, name).toBe("VALIDATION_ERROR");
      expect((await q(`SELECT status, sha256 FROM file_asset WHERE id = $1`, [t.assetId])).rows[0], name).toMatchObject({ status: "REJECTED", sha256: null });
      expect(await store.head(t.storageKey), name).toBeNull();
      expect((await q(`SELECT count(*)::int n FROM creative_version WHERE file_asset_id = $1`, [t.assetId])).rows[0].n).toBe(0);
    }
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'CREATIVE_UPLOAD_REJECTED'`)).rows;
    expect(audit.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(audit)).not.toMatch(/svg|script|html/i);
  });

  it("rejects an upload whose size differs from the declared size", async () => {
    const png = makePng(8, 6);
    const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, { mime: "image/png", sizeBytes: png.length + 5, rightsAcknowledged: true }, {}, deps());
    store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes: png, now: T0 });
    expect((await errOf(svc.completeUpload(db(), claim(owner), fx.bookingId, { assetId: t.assetId, rightsAcknowledged: true }, {}, deps()))).fields?.file).toMatch(/declared size/);
    expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [t.assetId])).rows[0].status).toBe("REJECTED");
  });

  it("rejects an infected file (test scanner) and never creates a version", async () => {
    const png = makePng(8, 6, [pngChunk("tEXt", Buffer.from("c\0" + EICAR_TEST_STRING, "latin1"))]);
    const e = await errOf(upload(png));
    expect(e.fields?.file).toMatch(/security scan/);
    const a = (await q(`SELECT status, scan_status FROM file_asset WHERE status = 'REJECTED' AND scan_status = 'INFECTED'`)).rows;
    expect(a.length).toBeGreaterThanOrEqual(1);
  });

  it("refuses forged and foreign references: another organization's asset id, a token for another key, and an unknown asset", async () => {
    const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, body, {}, deps());
    expect((await errOf(svc.completeUpload(db(), claim(foreignOwner, foreignOrgId), foreignBookingId, { assetId: t.assetId, rightsAcknowledged: true }, {}, deps()))).code).toBe("NOT_FOUND");
    expect((await errOf(svc.completeUpload(db(), claim(owner), fx.bookingId, { assetId: "00000000-0000-4000-8000-000000000000", rightsAcknowledged: true }, {}, deps()))).code).toBe("NOT_FOUND");
    expect((await errOf(svc.completeUpload(db(), claim(viewer), fx.bookingId, { assetId: t.assetId, rightsAcknowledged: true }, {}, deps()))).code).toBe("FORBIDDEN");
    // A token scoped to this asset cannot write a different key or serve another asset.
    const other = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, body, {}, deps());
    expect(store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: other.storageKey, bytes: makePng(), now: T0 }).ok).toBe(false);
    expect(store.clientUpload({ token: t.token, assetId: other.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes: makePng(), now: T0 }).ok).toBe(false);
    expect(store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: foreignOrgId, storageKey: t.storageKey, bytes: makePng(), now: T0 }).ok).toBe(false);
    expect(store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes: makePng(), now: new Date(T0.getTime() + 601_000) }).ok).toBe(false);
  });
});

describe("asset binding: completion only for the booking and line the token was requested for", () => {
  it("rejects completion under another booking or line of the same organization, and still completes under the original", async () => {
    // A second booking with its own line in the same organization as fx.
    const { quoteId } = await insertQuote(database.pool, { organization_id: fx.orgId, created_by: fx.staffId });
    const quoteLineId = await insertQuoteLine(database.pool, quoteId, fx.placementId);
    await acceptQuote(database.pool, { quoteId, staffId: fx.staffId });
    const otherBookingId = await insertRow(database.pool, "booking", { quote_id: quoteId, organization_id: fx.orgId, reference: `B-${Math.random().toString(36).slice(2, 10)}`, start_date: "2031-01-01", end_date: "2031-01-08", created_by: fx.staffId });
    const otherLineId = await insertRow(database.pool, "booking_line", { booking_id: otherBookingId, quote_line_id: quoteLineId, placement_id: fx.placementId, start_date: "2031-01-01", end_date: "2031-01-08", booked_quantity: 1, ...LINE_AMOUNTS, schedule_snapshot: JSON.stringify({ note: "SYNTHETIC" }) });

    const bytes = makePng(12, 12);
    const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, { mime: "image/png", sizeBytes: bytes.length, rightsAcknowledged: true, bookingLineId: fx.bookingLineId }, {}, deps());
    expect(store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes, now: T0 }).ok).toBe(true);
    const bound = (await q(`SELECT booking_id, booking_line_id FROM file_asset WHERE id = $1`, [t.assetId])).rows[0];
    expect(bound).toMatchObject({ booking_id: fx.bookingId, booking_line_id: fx.bookingLineId });

    const complete = (bookingId: string, line?: string) => svc.completeUpload(db(), claim(owner), bookingId, { assetId: t.assetId, rightsAcknowledged: true, ...(line ? { bookingLineId: line } : {}) }, {}, deps());
    // Another own booking, with its own line or with no line.
    expect((await errOf(complete(otherBookingId, otherLineId))).code).toBe("NOT_FOUND");
    expect((await errOf(complete(otherBookingId))).code).toBe("NOT_FOUND");
    // The right booking but no line, and a line that belongs to another booking.
    expect((await errOf(complete(fx.bookingId))).code).toBe("NOT_FOUND");
    expect((await errOf(complete(fx.bookingId, otherLineId))).code).toBe("NOT_FOUND");
    expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [t.assetId])).rows[0].status).toBe("UPLOADING");
    expect((await q(`SELECT count(*)::int AS n FROM creative_version WHERE file_asset_id = $1`, [t.assetId])).rows[0].n).toBe(0);
    // The matching booking and line still completes.
    const dto = await complete(fx.bookingId, fx.bookingLineId);
    expect(dto).toMatchObject({ bookingId: fx.bookingId, bookingLineId: fx.bookingLineId });
  });

  it("an unscoped token stays unscoped: a line cannot be chosen at completion", async () => {
    const bytes = makePng(13, 13);
    const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, { mime: "image/png", sizeBytes: bytes.length, rightsAcknowledged: true }, {}, deps());
    store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes, now: T0 });
    expect((await errOf(svc.completeUpload(db(), claim(owner), fx.bookingId, { assetId: t.assetId, rightsAcknowledged: true, bookingLineId: fx.bookingLineId }, {}, deps()))).code).toBe("NOT_FOUND");
    expect((await svc.completeUpload(db(), claim(owner), fx.bookingId, { assetId: t.assetId, rightsAcknowledged: true }, {}, deps())).bookingLineId).toBeNull();
  });
});

describe("scan gate: no release from quarantine without a clean scan or an audited override", () => {
  let quarantined: svc.CreativeVersionDto;

  it("keeps an unscanned file QUARANTINED, never downloadable, never reviewable", async () => {
    quarantined = (await upload(makePng(10, 10), { runtime: rtNoScan })).dto;
    expect(quarantined).toMatchObject({ status: "QUARANTINED", assetStatus: "QUARANTINED", scanStatus: "NOT_SCANNED" });
    expect((await errOf(svc.readOwnAsset(db(), claim(owner), quarantined.fileAssetId, {}, deps()))).code).toBe("NOT_FOUND");
    expect((await errOf(svc.readAssetForStaff(db(), { userId: admin.id }, quarantined.id, {}, deps()))).code).toBe("NOT_FOUND");
    const e = await errOf(svc.reviewCreative(db(), { userId: admin.id }, quarantined.id, { decision: "APPROVE", expectedVersion: quarantined.version, regulatoryClearanceRef: "NOT_APPLICABLE" }, {}, deps()));
    expect(e.code).toBe("INVALID_TRANSITION");
  });

  it("the database refuses VERIFIED creative bytes without a clean scan or override", async () => {
    await expectPgError(q(`UPDATE file_asset SET status = 'VERIFIED', verified_at = now() WHERE id = $1`, [quarantined.fileAssetId]), PG.check, "file_asset_scan_gate_check");
  });

  it("override needs a reason, the current version and an admin; it is audited and moves the version to IN_REVIEW", async () => {
    const staff = { userId: admin.id };
    expect((await errOf(svc.overrideScan(db(), staff, quarantined.id, { expectedVersion: quarantined.version }, {}, deps()))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(svc.overrideScan(db(), staff, quarantined.id, { expectedVersion: quarantined.version, reason: "   " }, {}, deps()))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(svc.overrideScan(db(), staff, quarantined.id, { expectedVersion: 99, reason: "SYNTHETIC scanner unavailable" }, {}, deps()))).code).toBe("VERSION_CONFLICT");
    expect((await errOf(svc.overrideScan(db(), { userId: owner.id }, quarantined.id, { expectedVersion: quarantined.version, reason: "SYNTHETIC x" }, {}, deps()))).code).toBe("FORBIDDEN");
    expect((await errOf(svc.overrideScan(db(), staff, quarantined.id, { expectedVersion: quarantined.version, reason: "SYNTHETIC x" }, {}, deps(null)))).code).toBe("STORAGE_DISABLED");
    const out = await svc.overrideScan(db(), staff, quarantined.id, { expectedVersion: quarantined.version, reason: "SYNTHETIC scanner not configured, inspected manually" }, { requestId: "req_o" }, deps());
    expect(out).toMatchObject({ status: "IN_REVIEW", assetStatus: "VERIFIED", scanStatus: "NOT_SCANNED", scanOverridden: true });
    const a = (await q(`SELECT scan_override_by, scan_override_reason FROM file_asset WHERE id = $1`, [quarantined.fileAssetId])).rows[0];
    expect(a.scan_override_by).toBe(admin.id);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'CREATIVE_SCAN_OVERRIDDEN' AND entity_id = $1`, [quarantined.id])).rows;
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toMatch(/SYNTHETIC/);
    // Once released it cannot be overridden again.
    expect((await errOf(svc.overrideScan(db(), staff, quarantined.id, { expectedVersion: out.version, reason: "SYNTHETIC again" }, {}, deps()))).code).toBe("INVALID_TRANSITION");
  });

  it("strict mode: the admin who overrode a scan cannot approve that file, another admin can; with the flag off the same admin still can", async () => {
    const strict = { ...deps(rtNoScan), requireDifferentApprover: true };
    const lenient = { ...deps(rtNoScan), requireDifferentApprover: false };
    const approve = (v: { version: number }) => ({ decision: "APPROVE", expectedVersion: v.version, regulatoryClearanceRef: "NOT_APPLICABLE" });
    const mk = async () => {
      const dto = (await upload(makePng(14, 14), { runtime: rtNoScan })).dto;
      return svc.overrideScan(db(), { userId: admin.id }, dto.id, { expectedVersion: dto.version, reason: "SYNTHETIC scanner unavailable" }, {}, lenient);
    };
    const one = await mk();
    const before = (await q(`SELECT status, version FROM creative_version WHERE id = $1`, [one.id])).rows[0];
    const denied = await errOf(svc.reviewCreative(db(), { userId: admin.id }, one.id, approve(one), {}, strict));
    expect(denied.code).toBe("FORBIDDEN");
    expect((await q(`SELECT status, version FROM creative_version WHERE id = $1`, [one.id])).rows[0]).toEqual(before);
    expect((await svc.reviewCreative(db(), { userId: otherAdmin.id }, one.id, approve(one), {}, strict)).status).toBe("APPROVED");
    const two = await mk();
    expect((await svc.reviewCreative(db(), { userId: admin.id }, two.id, approve(two), {}, lenient)).status).toBe("APPROVED");
    // A file with a clean scan was never overridden, so strict mode does not stop its reviewer.
    const clean = (await upload(makePng(15, 15))).dto;
    expect((await svc.reviewCreative(db(), { userId: admin.id }, clean.id, approve(clean), {}, { ...deps(), requireDifferentApprover: true })).status).toBe("APPROVED");
  });

  it("an override refuses bytes that no longer match the recorded hash", async () => {
    const q2 = (await upload(makePng(12, 12), { runtime: rtNoScan })).dto;
    const key = (await q(`SELECT storage_key FROM file_asset WHERE id = $1`, [q2.fileAssetId])).rows[0].storage_key as string;
    // Tamper with the stored object directly.
    (store as unknown as { objects: Map<string, { bytes: Uint8Array }> }).objects.get(key)!.bytes = makePng(13, 13);
    expect((await errOf(svc.overrideScan(db(), { userId: admin.id }, q2.id, { expectedVersion: q2.version, reason: "SYNTHETIC check" }, {}, deps()))).code).toBe("INVALID_TRANSITION");
  });
});

describe("review, supersede and immutability", () => {
  let booking: BookingFixture;
  let member: TestStaff;
  beforeAll(async () => {
    booking = await insertBookingFixture(database.pool);
    member = await join(booking.orgId, "ADVERTISER_ADMIN");
  });
  const staff = () => ({ userId: admin.id });
  const approve = (v: svc.CreativeVersionDto, extra: Record<string, unknown> = {}) => ({ decision: "APPROVE", expectedVersion: v.version, regulatoryClearanceRef: "NOT_APPLICABLE", ...extra });

  it("approval needs staff, the current version, a clearance reference; it records the decision and points the booking line at it", async () => {
    const v1 = (await upload(makePng(20, 10), { user: member, booking })).dto;
    expect((await errOf(svc.reviewCreative(db(), { userId: member.id }, v1.id, approve(v1), {}, deps()))).code).toBe("FORBIDDEN");
    expect((await errOf(svc.reviewCreative(db(), staff(), v1.id, { decision: "APPROVE", expectedVersion: v1.version }, {}, deps()))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(svc.reviewCreative(db(), staff(), v1.id, approve(v1, { regulatoryClearanceRef: " " }), {}, deps()))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(svc.reviewCreative(db(), staff(), v1.id, approve(v1, { expectedVersion: v1.version + 5 }), {}, deps()))).code).toBe("VERSION_CONFLICT");
    expect((await errOf(svc.reviewCreative(db(), staff(), v1.id, approve(v1), {}, deps(null)))).code).toBe("STORAGE_DISABLED");
    const done = await svc.reviewCreative(db(), staff(), v1.id, approve(v1, { regulatoryClearanceRef: "SYNTHETIC-CLR-1" }), { requestId: "req_a" }, deps());
    expect(done).toMatchObject({ status: "APPROVED", regulatoryClearanceRef: "SYNTHETIC-CLR-1" });
    expect((await q(`SELECT current_approved_creative_id FROM booking_line WHERE id = $1`, [booking.bookingLineId])).rows[0].current_approved_creative_id).toBe(v1.id);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'CREATIVE_APPROVED' AND entity_id = $1`, [v1.id])).rows;
    expect(JSON.stringify(audit)).not.toMatch(/SYNTHETIC/);
    // A decided version cannot be decided again.
    expect((await errOf(svc.reviewCreative(db(), staff(), v1.id, { decision: "REJECT", expectedVersion: done.version, reason: "SYNTHETIC late" }, {}, deps()))).code).toBe("INVALID_TRANSITION");
  });

  it("approving a newer version supersedes the previous approved one, and the pointer follows", async () => {
    const v2 = (await upload(makeJpeg(20, 10), { user: member, booking, mime: "image/jpeg" })).dto;
    const done = await svc.reviewCreative(db(), staff(), v2.id, approve(v2), {}, deps());
    expect(done.status).toBe("APPROVED");
    const rows = (await q(`SELECT version_no, status FROM creative_version WHERE booking_id = $1 ORDER BY version_no`, [booking.bookingId])).rows;
    expect(rows).toEqual([{ version_no: 1, status: "SUPERSEDED" }, { version_no: 2, status: "APPROVED" }]);
    expect((await q(`SELECT current_approved_creative_id FROM booking_line WHERE id = $1`, [booking.bookingLineId])).rows[0].current_approved_creative_id).toBe(v2.id);
  });

  it("rejection needs a reason and records it; a rejected version is final", async () => {
    const v = (await upload(makePng(21, 10), { user: member, booking })).dto;
    expect((await errOf(svc.reviewCreative(db(), staff(), v.id, { decision: "REJECT", expectedVersion: v.version }, {}, deps()))).code).toBe("VALIDATION_ERROR");
    const done = await svc.reviewCreative(db(), staff(), v.id, { decision: "REJECT", expectedVersion: v.version, reason: "SYNTHETIC wrong format" }, {}, deps());
    expect(done).toMatchObject({ status: "REJECTED", rejectionReason: "SYNTHETIC wrong format" });
    // The previous approved version is untouched by a rejection.
    expect((await q(`SELECT count(*)::int n FROM creative_version WHERE booking_id = $1 AND status = 'APPROVED'`, [booking.bookingId])).rows[0].n).toBe(1);
  });

  it("re-verifies the hash at approval: tampered bytes cannot be approved", async () => {
    const v = (await upload(makePng(22, 10), { user: member, booking })).dto;
    const key = (await q(`SELECT storage_key FROM file_asset WHERE id = $1`, [v.fileAssetId])).rows[0].storage_key as string;
    (store as unknown as { objects: Map<string, { bytes: Uint8Array }> }).objects.get(key)!.bytes = makePng(23, 10);
    expect((await errOf(svc.reviewCreative(db(), staff(), v.id, approve(v), {}, deps()))).code).toBe("INVALID_TRANSITION");
    expect((await q(`SELECT status FROM creative_version WHERE id = $1`, [v.id])).rows[0].status).toBe("IN_REVIEW");
    // And tampered bytes are never served.
    expect((await errOf(svc.readOwnAsset(db(), claim(member, booking.orgId), v.fileAssetId, {}, deps()))).code).toBe("NOT_FOUND");
  });

  it("creative_version rows are immutable and cannot be deleted; assets in use cannot be deleted (RESTRICT)", async () => {
    const id = (await q(`SELECT id, file_asset_id FROM creative_version WHERE booking_id = $1 AND status = 'APPROVED'`, [booking.bookingId])).rows[0];
    await expectPgError(q(`UPDATE creative_version SET sha256 = $2 WHERE id = $1`, [id.id, "b".repeat(64)]), PG.integrity);
    await expectPgError(q(`UPDATE creative_version SET mime = 'image/png' WHERE id = $1`, [id.id]), PG.integrity);
    await expectPgError(q(`UPDATE creative_version SET file_asset_id = $2 WHERE id = $1`, [id.id, (await q(`SELECT id FROM file_asset WHERE id <> $1 LIMIT 1`, [id.file_asset_id])).rows[0].id]), PG.integrity);
    await expectPgError(q(`DELETE FROM creative_version WHERE id = $1`, [id.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM file_asset WHERE id = $1`, [id.file_asset_id]), PG.restrict, "creative_version_file_asset_id_file_asset_id_fk");
  });
});

describe("downloads: VERIFIED only, owning organization only", () => {
  it("serves bytes to owner and viewer of the owning org and to staff, and never to another org or non-members", async () => {
    const png = makePng(30, 20);
    const v = (await upload(png)).dto;
    for (const who of [owner, viewer]) {
      const r = await svc.readOwnAsset(db(), claim(who), v.fileAssetId, {}, deps());
      expect(Buffer.from(r.bytes).equals(png)).toBe(true);
      expect(r.mime).toBe("image/png");
    }
    expect(Buffer.from((await svc.readAssetForStaff(db(), { userId: admin.id }, v.id, {}, deps())).bytes).equals(png)).toBe(true);
    for (const [who, org] of [[foreignOwner, foreignOrgId], [foreignOwner, fx.orgId], [stranger, fx.orgId], [staffNotMember, fx.orgId], [revokedMember, fx.orgId]] as const) {
      expect((await errOf(svc.readOwnAsset(db(), claim(who, org), v.fileAssetId, {}, deps()))).code).toBe("NOT_FOUND");
    }
    expect((await errOf(svc.readAssetForStaff(db(), { userId: owner.id }, v.id, {}, deps()))).code).toBe("FORBIDDEN");
    expect((await errOf(svc.readOwnAsset(db(), claim(owner), v.fileAssetId, {}, deps(null)))).code).toBe("STORAGE_DISABLED");
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'CREATIVE_DOWNLOADED' AND entity_id = $1`, [v.fileAssetId])).rows;
    expect(audit.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(audit)).not.toMatch(/@|png/i);
  });

  it("never serves UPLOADING or REJECTED assets", async () => {
    const t = await svc.requestUploadToken(db(), claim(owner), fx.bookingId, body, {}, deps());
    store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes: makePng(), now: T0 });
    expect((await errOf(svc.readOwnAsset(db(), claim(owner), t.assetId, {}, deps()))).code).toBe("NOT_FOUND");
    const rejected = (await q(`SELECT id FROM file_asset WHERE status = 'REJECTED' AND organization_id = $1 LIMIT 1`, [fx.orgId])).rows[0].id;
    expect((await errOf(svc.readOwnAsset(db(), claim(owner), rejected, {}, deps()))).code).toBe("NOT_FOUND");
  });
});

describe("purge", () => {
  it("removes only eligible failed or abandoned assets and objects, bounded and idempotent, with audit rows", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const abandoned = await svc.requestUploadToken(db(), claim(m, b.orgId), b.bookingId, body, {}, deps());
    store.clientUpload({ token: abandoned.token, assetId: abandoned.assetId, organizationId: b.orgId, storageKey: abandoned.storageKey, bytes: makePng(), now: T0 });
    const stillUploading = await svc.requestUploadToken(db(), claim(m, b.orgId), b.bookingId, body, {}, deps(rt, new Date(T0.getTime() + 20 * 86_400_000)));
    const kept = (await upload(makePng(31, 20), { user: m, booking: b })).dto;
    const failed = await svc.requestUploadToken(db(), claim(m, b.orgId), b.bookingId, { ...body, sizeBytes: 5 }, {}, deps());
    store.clientUpload({ token: failed.token, assetId: failed.assetId, organizationId: b.orgId, storageKey: failed.storageKey, bytes: Buffer.from("12345"), now: T0 });
    await errOf(svc.completeUpload(db(), claim(m, b.orgId), b.bookingId, { assetId: failed.assetId, rightsAcknowledged: true }, {}, deps()));

    const early = new Date(T0.getTime() + 86_400_000);
    expect(await svc.purgeExpiredAssets(db(), { userId: admin.id }, {}, {}, deps(rt, early))).toMatchObject({ purged: 0 });
    const late = new Date(T0.getTime() + 8 * 86_400_000);
    expect((await errOf(svc.purgeExpiredAssets(db(), { userId: owner.id }, {}, {}, deps(rt, late)))).code).toBe("FORBIDDEN");
    expect((await errOf(svc.purgeExpiredAssets(db(), { userId: admin.id }, { limit: 0 }, {}, deps(rt, late)))).code).toBe("VALIDATION_ERROR");
    const many = (await q(`SELECT count(*)::int n FROM file_asset WHERE category = 'CREATIVE' AND status IN ('UPLOADING','REJECTED') AND retention_until <= $1`, [late])).rows[0].n as number;
    expect(many).toBeGreaterThan(2);
    const one = await svc.purgeExpiredAssets(db(), { userId: admin.id }, { limit: 1 }, {}, deps(rt, late));
    expect(one).toEqual({ purged: 1, more: true });
    const rest = await svc.purgeExpiredAssets(db(), { userId: admin.id }, { limit: 100 }, {}, deps(rt, late));
    expect(rest.purged).toBe(many - 1);
    expect(rest.more).toBe(false);
    expect(await svc.purgeExpiredAssets(db(), { userId: admin.id }, {}, {}, deps(rt, late))).toEqual({ purged: 0, more: false });
    // The abandoned and failed uploads are gone with their objects; the verified asset and the still-valid upload remain.
    expect((await q(`SELECT count(*)::int n FROM file_asset WHERE id = ANY($1)`, [[abandoned.assetId, failed.assetId]])).rows[0].n).toBe(0);
    expect(await store.head(abandoned.storageKey)).toBeNull();
    expect((await q(`SELECT count(*)::int n FROM file_asset WHERE id = ANY($1)`, [[kept.fileAssetId, stillUploading.assetId]])).rows[0].n).toBe(2);
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE action = 'CREATIVE_ASSET_PURGED'`)).rows[0].n).toBe(many);
    expect(JSON.stringify((await q(`SELECT metadata FROM audit_event WHERE action = 'CREATIVE_ASSET_PURGED'`)).rows)).not.toMatch(/@/);
    // System (cron) variant: nothing when storage is off, counts when on.
    expect(await svc.purgeExpiredAssetsSystem(db(), 10, deps(null, late))).toEqual({ purged: 0, more: false });
  });

  it("never purges an asset that an immutable version references, even past retention", async () => {
    const v = (await upload(makePng(33, 20), { runtime: rtNoScan })).dto;
    await q(`UPDATE file_asset SET retention_until = '2000-01-01' WHERE id = $1`, [v.fileAssetId]);
    await svc.purgeExpiredAssets(db(), { userId: admin.id }, {}, {}, deps());
    expect((await q(`SELECT count(*)::int n FROM file_asset WHERE id = $1`, [v.fileAssetId])).rows[0].n).toBe(1);
  });
});

describe("staff queue", () => {
  it("lists IN_REVIEW first, filters by status, and refuses non-staff", async () => {
    const items = await svc.listCreatives(db(), { userId: admin.id }, {});
    expect(items.length).toBeGreaterThan(3);
    const ranks = items.map((i) => (i.status === "IN_REVIEW" ? 0 : i.status === "QUARANTINED" ? 1 : 3));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect((await svc.listCreatives(db(), { userId: admin.id }, { status: "APPROVED" })).every((i) => i.status === "APPROVED")).toBe(true);
    expect((await errOf(svc.listCreatives(db(), { userId: owner.id }, {}))).code).toBe("FORBIDDEN");
    expect((await errOf(svc.listCreatives(db(), { userId: admin.id }, { status: "NOPE" }))).code).toBe("VALIDATION_ERROR");
    const inactive = await makeStaff(database);
    await deactivate(database, inactive.id);
    expect((await errOf(svc.listCreatives(db(), { userId: inactive.id }, {}))).code).toBe("FORBIDDEN");
    expect((await svc.getCreative(db(), { userId: otherAdmin.id }, items[0]!.id)).id).toBe(items[0]!.id);
  });
});

describe("B5 gate: SCHEDULED only with an approved, verified creative", () => {
  it("gate is real when storage is on, ignores manual records, and refuses new manual records", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    expect(await creativeApprovedForBooking(db(), b.bookingId, "test")).toMatchObject({ approved: false, source: "NONE" });
    // Mode off keeps the audited manual record (deprecated).
    await q(`INSERT INTO booking_gate_record (booking_id, gate, kind, reason, recorded_by) VALUES ($1, 'CREATIVE_APPROVED', 'MANUAL_RECORD', 'SYNTHETIC offline', $2)`, [b.bookingId, admin.id]);
    expect(await creativeApprovedForBooking(db(), b.bookingId, "off")).toMatchObject({ approved: true, source: "MANUAL_RECORD" });
    // With storage on the manual record no longer counts.
    expect(await creativeApprovedForBooking(db(), b.bookingId, "test")).toMatchObject({ approved: false });
    expect((await creativeApprovedForBooking(db(), b.bookingId, "vercel-blob")).approved).toBe(false);
    // An unrecognised or disallowed mode fails closed: it never re-enables the manual record.
    expect(await creativeApprovedForBooking(db(), b.bookingId, "invalid")).toMatchObject({ approved: false, source: "NONE" });

    const inReview = (await upload(makePng(40, 20), { user: m, booking: b })).dto;
    expect((await creativeApprovedForBooking(db(), b.bookingId, "test")).approved).toBe(false);
    await svc.reviewCreative(db(), { userId: admin.id }, inReview.id, { decision: "APPROVE", expectedVersion: inReview.version, regulatoryClearanceRef: "NOT_APPLICABLE" }, {}, deps());
    expect(await creativeApprovedForBooking(db(), b.bookingId, "test")).toMatchObject({ approved: true, source: "MODULE" });
    // An approved version whose asset is not VERIFIED does not pass (defense in depth; the asset is quarantined by hand here).
    await q(`ALTER TABLE file_asset DISABLE TRIGGER ALL`);
    await q(`UPDATE file_asset SET status = 'QUARANTINED' WHERE id = $1`, [inReview.fileAssetId]);
    await q(`ALTER TABLE file_asset ENABLE TRIGGER ALL`);
    expect((await creativeApprovedForBooking(db(), b.bookingId, "test")).approved).toBe(false);
  });
});

describe("B5 operations with storage on", () => {
  const prev = process.env.CREATIVE_STORAGE_MODE;
  beforeAll(() => {
    process.env.CREATIVE_STORAGE_MODE = "test";
  });
  afterAll(() => {
    if (prev === undefined) delete process.env.CREATIVE_STORAGE_MODE;
    else process.env.CREATIVE_STORAGE_MODE = prev;
  });

  it("refuses the manual creative record and shows the real gate in the operations view", async () => {
    const b = await insertBookingFixture(database.pool);
    const view = await ops.getBookingOperations(db(), { userId: admin.id }, b.bookingId, { now: new Date("2031-06-01T10:00:00Z") });
    expect(view.creative).toMatchObject({ approved: false, source: "NONE" });
    expect(view.creative.message).not.toMatch(/not yet available/);
    const e = await errOf(ops.recordGateRecord(db(), { userId: admin.id }, b.bookingId, "CREATIVE_APPROVED", { expectedVersion: 1, reason: "SYNTHETIC bypass attempt" }, {}, { now: new Date("2031-06-01T10:00:00Z") }));
    expect(e.code).toBe("INVALID_TRANSITION");
    expect(e.message).toMatch(/deprecated/);
    expect((await q(`SELECT count(*)::int n FROM booking_gate_record WHERE booking_id = $1`, [b.bookingId])).rows[0].n).toBe(0);
  });

  it("the CREATIVE_NOT_APPROVED blocker clears only after approval of a verified creative", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const now = new Date("2031-06-01T10:00:00Z");
    const codes = async () => Object.keys((await errOf(ops.transitionBooking(db(), { userId: admin.id }, b.bookingId, { target: "SCHEDULED", expectedVersion: 1 }, {}, { now }))).fields ?? {});
    expect(await codes()).toContain("CREATIVE_NOT_APPROVED");
    const v = (await upload(makePng(50, 20), { user: m, booking: b })).dto;
    expect(await codes()).toContain("CREATIVE_NOT_APPROVED");
    await svc.reviewCreative(db(), { userId: admin.id }, v.id, { decision: "APPROVE", expectedVersion: v.version, regulatoryClearanceRef: "NOT_APPLICABLE" }, {}, deps());
    expect(await codes()).not.toContain("CREATIVE_NOT_APPROVED");
  });
});

describe("B5 operations with an unrecognised CREATIVE_STORAGE_MODE (fails closed)", () => {
  const prev = process.env.CREATIVE_STORAGE_MODE;
  afterAll(() => {
    if (prev === undefined) delete process.env.CREATIVE_STORAGE_MODE;
    else process.env.CREATIVE_STORAGE_MODE = prev;
  });

  it.each(["garbage", "TEST"])("mode %s does not re-enable the manual override: record refused, existing record ignored, upload disabled", async (mode) => {
    const b = await insertBookingFixture(database.pool);
    const now = new Date("2031-06-01T10:00:00Z");
    // An older manual record made while the mode was off.
    delete process.env.CREATIVE_STORAGE_MODE;
    await ops.recordGateRecord(db(), { userId: admin.id }, b.bookingId, "CREATIVE_APPROVED", { expectedVersion: 1, reason: "SYNTHETIC offline approval" }, {}, { now });
    expect((await ops.getBookingOperations(db(), { userId: admin.id }, b.bookingId, { now })).creative).toMatchObject({ approved: true, source: "MANUAL_RECORD" });

    process.env.CREATIVE_STORAGE_MODE = mode;
    const view = await ops.getBookingOperations(db(), { userId: admin.id }, b.bookingId, { now });
    expect(view.creative).toMatchObject({ approved: false, source: "NONE" });
    const b2 = await insertBookingFixture(database.pool);
    const e = await errOf(ops.recordGateRecord(db(), { userId: admin.id }, b2.bookingId, "CREATIVE_APPROVED", { expectedVersion: 1, reason: "SYNTHETIC bypass attempt" }, {}, { now }));
    expect(e.code).toBe("INVALID_TRANSITION");
    expect((await q(`SELECT count(*)::int n FROM booking_gate_record WHERE booking_id = $1`, [b2.bookingId])).rows[0].n).toBe(0);
    const { getCreativeRuntime } = await import("../../src/modules/creatives/runtime");
    expect(getCreativeRuntime()).toBeNull();
  });
});
