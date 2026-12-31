import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminError } from "../../src/modules/admin/errors";
import * as ops from "../../src/modules/bookings/operations";
import { reportEvidenceForBooking } from "../../src/modules/bookings/ports";
import { HTML_BYTES, makeJpeg, makePng, pngChunk } from "../../src/modules/creatives/fixtures";
import * as creatives from "../../src/modules/creatives/service";
import type { CreativeRuntime } from "../../src/modules/creatives/runtime";
import { EICAR_TEST_STRING, notConfiguredScanner, testScanner } from "../../src/modules/creatives/scanner";
import { MemoryMediaStore } from "../../src/modules/creatives/storage";
import { hasPublishedReport } from "../../src/modules/delivery/repo";
import * as evidenceSvc from "../../src/modules/delivery/evidence";
import * as reports from "../../src/modules/delivery/report";
import * as svc from "../../src/modules/delivery/service";
import { PORTAL_REPORT_KEYS, type ImportPreview, type ImportResult } from "../../src/modules/delivery/types";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertApprovedVersion, insertBookingFixture, insertRow, makeBookingLive, type BookingFixture } from "./helpers/release-b";

/**
 * B9 on real PostgreSQL: import dry run and apply, dedupe and concurrency, coverage, wall evidence, report revisions and immutability,
 * portal visibility, the B5 completion gate, audit hygiene and authorization. Every identifier and byte is SYNTHETIC.
 */
let database: TestDatabase;
let admin: TestStaff;
let inactive: TestStaff;
let nonStaff: TestStaff;
let sx: BookingFixture; // screen booking, LIVE
let wx: BookingFixture; // wall booking, LIVE
let versionId: string;
const store = new MemoryMediaStore("e".repeat(40));
const rt: CreativeRuntime = { store, scanner: testScanner };
const NOW = new Date("2031-01-07T12:00:00Z");
const db = () => database.db as never;
const A = () => ({ userId: admin.id });
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
const fixtureCsv = readFileSync(new URL("../fixtures/synthetic-screen-log.csv", import.meta.url), "utf8");
const SENTINEL_COLUMN = "SENTINEL_COLUMN_NAME";
const SENTINEL_GAP = "SENTINEL_GAP_NOTE";

const mapping = {
  sourceSystem: "synthetic-cms",
  columns: { eventId: "event_id", deviceRef: "device_id", creativeRef: "creative_id", startedAt: "started_at", duration: "duration_s", outcome: "result" },
  time: { format: "ISO8601", timezone: "UTC" },
  durationUnit: "SECONDS",
  completedValues: ["completed"],
  assumeAllCompleted: false,
};
const coverage = { start: "2031-01-01T00:00:00Z", end: "2031-01-07T12:00:00Z", gaps: [] as Array<{ from: string; to: string; note?: string }>, deviceRefs: [] as string[] };
const req = (mode: "dry_run" | "apply", content = fixtureCsv, extra: Record<string, unknown> = {}) => ({ mode, format: "CSV", content, mapping, coverage, ...extra });
const dry = async (content = fixtureCsv, extra: Record<string, unknown> = {}) => (await svc.importDeliveryLog(db(), A(), req("dry_run", content, extra), {}, { now: NOW })) as ImportPreview;
const apply = async (content = fixtureCsv, extra: Record<string, unknown> = {}) => {
  const p = await dry(content, extra);
  return (await svc.importDeliveryLog(db(), A(), req("apply", content, { ...extra, previewToken: p.previewToken }), {}, { now: NOW })) as ImportResult;
};
const csvOf = (ids: string[], device = "SYNTH-DEVICE-1", start = "2031-01-03T09:00:00Z") =>
  `event_id,device_id,creative_id,started_at,duration_s,result\n${ids.map((id, i) => `${id},${device},SYNTH-CREATIVE-A,${new Date(Date.parse(start) + i * 60_000).toISOString()},10,completed`).join("\n")}\n`;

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
  inactive = await makeStaff(database, { active: false });
  nonStaff = await makeStaff(database, { asStaff: false });
  // Created with admin as the booking creator so staff foreign keys hold.
  sx = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
  wx = await insertBookingFixture(database.pool);
  await makeBookingLive(database.pool, sx);
  await makeBookingLive(database.pool, wx);
  versionId = await insertApprovedVersion(database.pool, sx);
  await svc.createMapping(db(), A(), { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-1", placementId: sx.placementId });
  await svc.createMapping(db(), A(), { kind: "CREATIVE", sourceSystem: "synthetic-cms", vendorCreativeId: "SYNTH-CREATIVE-A", creativeVersionId: versionId });
});
afterAll(async () => {
  await closeAppDb();
  await database.drop();
});

describe("import dry run", () => {
  it("writes nothing and previews codes and counts without echoing rows", async () => {
    const tables = ["delivery_event", "ingestion_batch", "delivery_coverage", "audit_event", "idempotency", "outbox"];
    const before = await Promise.all(tables.map(count));
    const p = await dry();
    expect(await Promise.all(tables.map(count))).toEqual(before);
    expect(p).toMatchObject({ mode: "dry_run", rowsParsed: 10, rowsAccepted: 3, rowsDuplicate: 1, rowsRejected: 6 });
    expect(p.rejectCounts).toEqual({ NON_COMPLETED_OUTCOME: 1, UNKNOWN_DEVICE: 1, UNKNOWN_CAMPAIGN_OR_CREATIVE: 1, OUT_OF_WINDOW: 1, MALFORMED: 1, DUPLICATE: 1, CLOCK_SKEW: 1 });
    expect(p.rejectedSamples.map((s) => `${s.row}:${s.code}`)).toEqual(["4:NON_COMPLETED_OUTCOME", "5:UNKNOWN_DEVICE", "6:UNKNOWN_CAMPAIGN_OR_CREATIVE", "7:OUT_OF_WINDOW", "8:MALFORMED", "9:DUPLICATE", "10:CLOCK_SKEW"]);
    expect(JSON.stringify(p)).not.toMatch(/SYNTH-EVT|SYNTH-DEVICE/);
    expect(p.previewToken).toMatch(/^[0-9a-f]{64}$/);
  });
  it("rejects a file that is too large, has too many rows, or lacks a mapped column, and the declared coverage in the future", async () => {
    expect((await errOf(svc.importDeliveryLog(db(), A(), req("dry_run", `event_id\n${"x".repeat(2 * 1024 * 1024)}`), {}, { now: NOW }))).fields?.content).toMatch(/larger than/);
    const many = `event_id,device_id,creative_id,started_at,duration_s,result\n${Array.from({ length: 10_001 }, (_, i) => `E${i},D,C,2031-01-02T08:00:00Z,1,completed`).join("\n")}\n`;
    expect((await errOf(svc.importDeliveryLog(db(), A(), req("dry_run", many), {}, { now: NOW }))).fields?.content).toMatch(/more than 10000 rows/);
    expect((await errOf(svc.importDeliveryLog(db(), A(), req("dry_run", "event_id,device_id\n1,2\n"), {}, { now: NOW }))).fields?.mapping).toMatch(/creative_id/);
    const future = { ...req("dry_run"), coverage: { ...coverage, end: "2031-02-01T00:00:00Z" } };
    expect((await errOf(svc.importDeliveryLog(db(), A(), future, {}, { now: NOW }))).fields?.["coverage.end"]).toMatch(/future/);
  });
  it("handles JSON exports with a different mapping and a local time zone", async () => {
    const json = JSON.stringify([{ id: "J1", dev: "SYNTH-DEVICE-1", cr: "SYNTH-CREATIVE-A", at: "2031-01-04 09:00:00", ms: 10000, ok: "DONE" }, { id: "J2", dev: "SYNTH-DEVICE-1", cr: "SYNTH-CREATIVE-A", at: "2031-01-04 09:01:00", ms: 10000, ok: "ABORTED" }]);
    const m = { ...mapping, columns: { eventId: "id", deviceRef: "dev", creativeRef: "cr", startedAt: "at", duration: "ms", outcome: "ok" }, time: { format: "LOCAL_DATETIME", timezone: "Africa/Accra" }, durationUnit: "MILLISECONDS", completedValues: ["done"] };
    const p = (await svc.importDeliveryLog(db(), A(), { mode: "dry_run", format: "JSON", content: json, mapping: m, coverage }, {}, { now: NOW })) as ImportPreview;
    expect(p).toMatchObject({ rowsParsed: 2, rowsAccepted: 1, rejectCounts: { NON_COMPLETED_OUTCOME: 1 } });
  });
});

describe("import apply, dedupe and coverage", () => {
  let first: ImportResult;
  it("needs the dry run token and writes nothing without it", async () => {
    const before = await count("delivery_event");
    for (const extra of [{}, { previewToken: "0".repeat(64) }]) {
      const e = await errOf(svc.importDeliveryLog(db(), A(), req("apply", fixtureCsv, extra), {}, { now: NOW }));
      expect(e.code).toBe("VALIDATION_ERROR");
      expect(e.fields?.previewToken).toBeTruthy();
    }
    // A token from different coverage does not apply to this file.
    const other = await dry(fixtureCsv, {});
    const e = await errOf(svc.importDeliveryLog(db(), A(), { ...req("apply", fixtureCsv, { previewToken: other.previewToken }), coverage: { ...coverage, end: "2031-01-06T00:00:00Z" } }, {}, { now: NOW }));
    expect(e.fields?.previewToken).toBeTruthy();
    expect(await count("delivery_event")).toBe(before);
    expect(await count("ingestion_batch")).toBe(0);
  });
  it("inserts only validated completed events, links them and records the batch, coverage and a PII-free audit row", async () => {
    first = await apply();
    expect(first).toMatchObject({ replayed: false, rowsParsed: 10, rowsInserted: 3, rowsDuplicate: 1, rowsRejected: 6, coverageRows: 1 });
    const ev = (await q(`SELECT external_event_id, booking_line_id, creative_version_id, placement_id, outcome, validated_at, ingestion_batch_id, duration_ms FROM delivery_event ORDER BY external_event_id`)).rows;
    expect(ev.map((e) => e.external_event_id)).toEqual(["SYNTH-EVT-0001", "SYNTH-EVT-0002", "SYNTH-EVT-0003"]);
    for (const e of ev) expect(e).toMatchObject({ booking_line_id: sx.bookingLineId, creative_version_id: versionId, placement_id: sx.placementId, outcome: "COMPLETED", ingestion_batch_id: first.batchId, duration_ms: 10_000 });
    const batch = (await q(`SELECT * FROM ingestion_batch`)).rows[0];
    expect(batch).toMatchObject({ source_system: "synthetic-cms", rows_parsed: 10, rows_inserted: 3, rows_duplicate: 1, rows_rejected: 6, format: "CSV" });
    expect(batch.mapping.columns.eventId).toBe("event_id");
    expect(batch.file_sha256).toBe(first.fileSha256);
    const cov = (await q(`SELECT booking_line_id, device_ref, covered_from, covered_to FROM delivery_coverage`)).rows;
    expect(cov).toHaveLength(1);
    expect(cov[0]).toMatchObject({ booking_line_id: sx.bookingLineId, device_ref: "SYNTH-DEVICE-1" });
    expect(new Date(cov[0].covered_from).toISOString()).toBe("2031-01-01T00:00:00.000Z");
    expect(new Date(cov[0].covered_to).toISOString()).toBe("2031-01-07T12:00:00.000Z");
    const audit = (await q(`SELECT action, metadata FROM audit_event WHERE entity_type = 'ingestion_batch'`)).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].action).toBe("DELIVERY_IMPORT_APPLIED");
    expect(JSON.stringify(audit[0].metadata)).not.toMatch(/SYNTH-|event_id|device_id/);
  });
  it("a rerun is a no-op that replays the stored batch", async () => {
    const again = await apply();
    expect(again).toMatchObject({ replayed: true, batchId: first.batchId, rowsInserted: 3 });
    expect(await count("delivery_event")).toBe(3);
    expect(await count("ingestion_batch")).toBe(1);
    expect(await count("delivery_coverage")).toBe(1);
  });
  it("a different file with overlapping events counts them as duplicates and inserts only new ones", async () => {
    const r = await apply(csvOf(["SYNTH-EVT-0001", "SYNTH-EVT-0002", "SYNTH-EVT-0003", "SYNTH-EVT-0100"]));
    expect(r).toMatchObject({ replayed: false, rowsInserted: 1, rowsDuplicate: 3 });
    expect(await count("delivery_event")).toBe(4);
  });
  it("concurrent applies of the same file write exactly one batch and one set of rows", async () => {
    const content = csvOf(["SYNTH-EVT-0200", "SYNTH-EVT-0201", "SYNTH-EVT-0202"], "SYNTH-DEVICE-1", "2031-01-04T09:00:00Z");
    const p = await dry(content);
    const results = (await Promise.all(Array.from({ length: 6 }, () => svc.importDeliveryLog(db(), A(), req("apply", content, { previewToken: p.previewToken }), {}, { now: NOW })))) as ImportResult[];
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.batchId)).size).toBe(1);
    expect(Number((await q(`SELECT count(*)::int n FROM delivery_event WHERE external_event_id LIKE 'SYNTH-EVT-02%'`)).rows[0].n)).toBe(3);
    expect(Number((await q(`SELECT count(*)::int n FROM ingestion_batch WHERE file_sha256 = $1`, [p.fileSha256])).rows[0].n)).toBe(1);
  });
  it("concurrent applies of different files with overlapping events never double count", async () => {
    const a = csvOf(["SYNTH-EVT-0300", "SYNTH-EVT-0301", "SYNTH-EVT-0302"], "SYNTH-DEVICE-1", "2031-01-05T09:00:00Z");
    const b = csvOf(["SYNTH-EVT-0301", "SYNTH-EVT-0302", "SYNTH-EVT-0303"], "SYNTH-DEVICE-1", "2031-01-05T10:00:00Z");
    const [pa, pb] = [await dry(a), await dry(b)];
    const out = (await Promise.all([svc.importDeliveryLog(db(), A(), req("apply", a, { previewToken: pa.previewToken }), {}, { now: NOW }), svc.importDeliveryLog(db(), A(), req("apply", b, { previewToken: pb.previewToken }), {}, { now: NOW })])) as ImportResult[];
    expect(out.reduce((n, r) => n + r.rowsInserted, 0)).toBe(4);
    expect(Number((await q(`SELECT count(*)::int n FROM delivery_event WHERE external_event_id LIKE 'SYNTH-EVT-03%'`)).rows[0].n)).toBe(4);
    for (const r of out) expect(r.rowsInserted + r.rowsDuplicate + r.rowsRejected).toBeLessThanOrEqual(r.rowsParsed);
  });
  it("rejects events inside a declared gap and records the gap on the batch", async () => {
    const content = csvOf(["SYNTH-EVT-0400", "SYNTH-EVT-0401"], "SYNTH-DEVICE-1", "2031-01-06T09:00:00Z");
    const gaps = [{ from: "2031-01-06T08:30:00Z", to: "2031-01-06T09:00:30Z", note: SENTINEL_GAP }];
    const r = await apply(content, { coverage: { ...coverage, gaps } });
    expect(r).toMatchObject({ rowsInserted: 1, rejectCounts: { OUT_OF_WINDOW: 1 } });
    const batch = (await q(`SELECT known_gaps FROM ingestion_batch WHERE id = $1`, [r.batchId])).rows[0];
    expect(batch.known_gaps).toHaveLength(1);
  });
  it("never fills gaps: an unmapped device's rows are rejected and create no coverage", async () => {
    const before = await count("delivery_coverage");
    const r = await apply(csvOf(["SYNTH-EVT-0500"], "SYNTH-DEVICE-77"));
    expect(r).toMatchObject({ rowsInserted: 0, rejectCounts: { UNKNOWN_DEVICE: 1 }, coverageRows: 0 });
    expect(await count("delivery_coverage")).toBe(before);
  });
  it("the database refuses a duplicate event and edits to batches, coverage and events' identity", async () => {
    await expectPgError(q(`INSERT INTO delivery_event (source_system, device_ref, external_event_id, placement_id, started_at, completed_at, duration_ms, outcome, ingestion_batch_id) VALUES ('synthetic-cms','SYNTH-DEVICE-1','SYNTH-EVT-0001',$1,now(),now(),1,'COMPLETED','x')`, [sx.placementId]), PG.unique, "delivery_event_source_key");
    await expectPgError(q(`UPDATE ingestion_batch SET rows_parsed = 1`), PG.integrity);
    await expectPgError(q(`DELETE FROM ingestion_batch`), PG.integrity);
    await expectPgError(q(`UPDATE delivery_coverage SET covered_to = covered_to + interval '1 day'`), PG.integrity);
  });
});

describe("device and creative mappings", () => {
  it("allows one active mapping per identifier, deactivates without editing, and checks references", async () => {
    const dup = await errOf(svc.createMapping(db(), A(), { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-1", placementId: sx.placementId }));
    expect(dup.fields?.deviceRef).toMatch(/already has an active mapping/);
    expect((await errOf(svc.createMapping(db(), A(), { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "X", placementId: randomUUID() }))).code).toBe("NOT_FOUND");
    expect((await errOf(svc.createMapping(db(), A(), { kind: "CREATIVE", sourceSystem: "synthetic-cms", vendorCreativeId: "X", creativeVersionId: randomUUID() }))).code).toBe("NOT_FOUND");
    const m = await svc.createMapping(db(), A(), { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-2", placementId: sx.placementId });
    await expectPgError(q(`UPDATE delivery_device_map SET device_ref = 'changed' WHERE id = $1`, [m.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM delivery_device_map WHERE id = $1`, [m.id]), PG.integrity);
    await svc.deactivateMapping(db(), A(), m.id, { kind: "DEVICE" });
    expect((await errOf(svc.deactivateMapping(db(), A(), m.id, { kind: "DEVICE" }))).code).toBe("NOT_FOUND");
    // A deactivated identifier can be mapped again.
    await svc.createMapping(db(), A(), { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-2", placementId: sx.placementId });
    await svc.deactivateMapping(db(), A(), (await svc.listMappings(db(), A())).devices.find((d) => d.deviceRef === "SYNTH-DEVICE-2" && d.active)!.id, { kind: "DEVICE" });
    expect((await svc.listMappings(db(), A())).devices.filter((d) => d.active).map((d) => d.deviceRef)).toEqual(["SYNTH-DEVICE-1"]);
  });
  it("restricts deleting a placement or creative version that a mapping uses", async () => {
    await expectPgError(q(`DELETE FROM creative_version WHERE id = $1`, [versionId]), [...PG.restrict, PG.integrity].flat() as string[]);
  });
});

// ---------------------------------------------------------------- evidence

const upload = async (b: BookingFixture, bytes: Buffer, o: { runtime?: CreativeRuntime; mime?: string; now?: Date } = {}) => {
  const runtime = o.runtime ?? rt;
  const t = await evidenceSvc.requestEvidenceUpload(db(), A(), b.bookingId, { bookingLineId: b.bookingLineId, mime: o.mime ?? "image/png", sizeBytes: bytes.length }, {}, { runtime, now: NOW });
  expect(store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: evidenceSvc.EVIDENCE_TOKEN_SCOPE, storageKey: t.storageKey, bytes, now: NOW }).ok).toBe(true);
  return t;
};
const evBody = (assetId: string, b: BookingFixture, over: Record<string, unknown> = {}) => ({ assetId, bookingLineId: b.bookingLineId, kind: "WALL_POSTED", capturedAt: "2031-01-02T08:00:00Z", locationVerificationMethod: "ON_SITE_VISIT", rightsAcknowledged: true, ...over });
const record = (b: BookingFixture, assetId: string, over: Record<string, unknown> = {}, runtime: CreativeRuntime | null = rt) => evidenceSvc.recordEvidence(db(), A(), b.bookingId, evBody(assetId, b, over), {}, { runtime, now: NOW });

describe("wall evidence", () => {
  it("records a PENDING item from a verified private photo, idempotently per asset", async () => {
    const t = await upload(wx, makePng(8, 6));
    const e = await record(wx, t.assetId);
    expect(e).toMatchObject({ status: "PENDING", statusLabel: "Pending review", kind: "WALL_POSTED", bookingLineId: wx.bookingLineId });
    const again = await record(wx, t.assetId);
    expect(again.id).toBe(e.id);
    const asset = (await q(`SELECT category, status, organization_id, access, scan_status, sha256 FROM file_asset WHERE id = $1`, [t.assetId])).rows[0];
    expect(asset).toMatchObject({ category: "EVIDENCE", status: "VERIFIED", organization_id: null, access: "PRIVATE", scan_status: "CLEAN" });
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Number((await q(`SELECT count(*)::int n FROM evidence WHERE file_asset_id = $1`, [t.assetId])).rows[0].n)).toBe(1);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE entity_type = 'evidence'`)).rows;
    expect(JSON.stringify(audit)).not.toMatch(/rightsAckAt|storage/);
  });
  it("reviews once; ACCEPTED and REJECTED are final in the service and in the database", async () => {
    const a = await record(wx, (await upload(wx, makeJpeg(8, 6), { mime: "image/jpeg" })).assetId, { kind: "WALL_INSPECTION" });
    expect((await errOf(evidenceSvc.reviewEvidence(db(), A(), a.id, { decision: "REJECT", expectedVersion: a.version, reason: " " }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(evidenceSvc.reviewEvidence(db(), A(), a.id, { decision: "ACCEPT", expectedVersion: a.version + 5 }))).code).toBe("VERSION_CONFLICT");
    const accepted = await evidenceSvc.reviewEvidence(db(), A(), a.id, { decision: "ACCEPT", expectedVersion: a.version });
    expect(accepted).toMatchObject({ status: "APPROVED", statusLabel: "Accepted" });
    expect((await errOf(evidenceSvc.reviewEvidence(db(), A(), a.id, { decision: "REJECT", expectedVersion: accepted.version, reason: "later" }))).code).toBe("INVALID_TRANSITION");
    await expectPgError(q(`UPDATE evidence SET captured_at = captured_at + interval '1 day' WHERE id = $1`, [a.id]), PG.integrity);
    await expectPgError(q(`UPDATE evidence SET status = 'REJECTED', rejection_reason = 'x' WHERE id = $1`, [a.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM evidence WHERE id = $1`, [a.id]), PG.integrity);

    const b = await record(wx, (await upload(wx, makePng(9, 6))).assetId, { kind: "WALL_REMOVED", capturedAt: "2031-01-06T08:00:00Z" });
    const rejected = await evidenceSvc.reviewEvidence(db(), A(), b.id, { decision: "REJECT", expectedVersion: b.version, reason: "SENTINEL_REJECT_REASON blurry" });
    expect(rejected).toMatchObject({ status: "REJECTED", rejectionReason: "SENTINEL_REJECT_REASON blurry" });
    await expectPgError(q(`UPDATE evidence SET status = 'APPROVED', reviewed_by = reviewed_by WHERE id = $1`, [b.id]), PG.integrity);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action LIKE 'EVIDENCE_%'`)).rows;
    expect(JSON.stringify(audit)).not.toMatch(/SENTINEL_REJECT_REASON/);
  });
  it("a PENDING row can change only its review fields", async () => {
    const c = await record(wx, (await upload(wx, makePng(10, 6))).assetId);
    await expectPgError(q(`UPDATE evidence SET location_verification_method = 'other' WHERE id = $1`, [c.id]), PG.integrity);
  });
  it("is wall-only and only for LIVE, SCHEDULED or COMPLETED bookings, with the rights acknowledgement and a sane capture time", async () => {
    const png = makePng(8, 6);
    const e1 = await errOf(evidenceSvc.requestEvidenceUpload(db(), A(), sx.bookingId, { bookingLineId: sx.bookingLineId, mime: "image/png", sizeBytes: png.length }, {}, { runtime: rt, now: NOW }));
    expect(e1.fields?.bookingLineId).toMatch(/wall placements only/);
    const confirmed = await insertBookingFixture(database.pool);
    expect((await errOf(evidenceSvc.requestEvidenceUpload(db(), A(), confirmed.bookingId, { bookingLineId: confirmed.bookingLineId, mime: "image/png", sizeBytes: png.length }, {}, { runtime: rt, now: NOW }))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(evidenceSvc.requestEvidenceUpload(db(), A(), wx.bookingId, { bookingLineId: confirmed.bookingLineId, mime: "image/png", sizeBytes: png.length }, {}, { runtime: rt, now: NOW }))).code).toBe("NOT_FOUND");
    const t = await upload(wx, png);
    expect((await errOf(record(wx, t.assetId, { rightsAcknowledged: false }))).fields?.rightsAcknowledged).toBeTruthy();
    expect((await errOf(record(wx, t.assetId, { capturedAt: "2031-02-01T00:00:00Z" }))).fields?.capturedAt).toMatch(/future/);
    expect((await errOf(record(wx, t.assetId, { bookingLineId: sx.bookingLineId }))).code).toBe("NOT_FOUND");
    expect((await errOf(record(wx, t.assetId, { kind: "SCREEN_REPORT" }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(record(wx, randomUUID()))).code).toBe("NOT_FOUND");
    expect(Number((await q(`SELECT count(*)::int n FROM evidence WHERE file_asset_id = $1`, [t.assetId])).rows[0].n)).toBe(0);
  });
  it("applies the B6 pipeline: type, content, scan, missing upload, and no scanner means no evidence", async () => {
    const bad = await upload(wx, Buffer.from(HTML_BYTES));
    expect((await errOf(record(wx, bad.assetId))).fields?.file).toBeTruthy();
    expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [bad.assetId])).rows[0].status).toBe("REJECTED");
    const infected = await upload(wx, makePng(8, 6, [pngChunk("tEXt", Buffer.from("c\0" + EICAR_TEST_STRING, "latin1"))]));
    expect((await errOf(record(wx, infected.assetId))).fields?.file).toMatch(/security scan/);
    expect((await q(`SELECT status, scan_status FROM file_asset WHERE id = $1`, [infected.assetId])).rows[0]).toMatchObject({ status: "REJECTED", scan_status: "INFECTED" });
    const noScan = await upload(wx, makePng(11, 6));
    expect((await errOf(record(wx, noScan.assetId, {}, { store, scanner: notConfiguredScanner }))).fields?.file).toMatch(/scanner/);
    expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [noScan.assetId])).rows[0].status).toBe("QUARANTINED");
    expect(Number((await q(`SELECT count(*)::int n FROM evidence WHERE file_asset_id = $1`, [noScan.assetId])).rows[0].n)).toBe(0);
    const t = await evidenceSvc.requestEvidenceUpload(db(), A(), wx.bookingId, { bookingLineId: wx.bookingLineId, mime: "image/png", sizeBytes: 10 }, {}, { runtime: rt, now: NOW });
    expect((await errOf(record(wx, t.assetId))).fields?.file).toMatch(/Upload the photo/);
  });
  it("serves the photo to staff only; no portal path reaches an evidence asset", async () => {
    const t = await upload(wx, makePng(12, 6));
    const e = await record(wx, t.assetId);
    const served = await evidenceSvc.readEvidenceFile(db(), A(), e.id, {}, { runtime: rt });
    expect(served.mime).toBe("image/png");
    expect(served.bytes.length).toBeGreaterThan(8);
    const m = await join((await q(`SELECT organization_id FROM booking WHERE id = $1`, [wx.bookingId])).rows[0].organization_id, "ADVERTISER_ADMIN");
    const err = await errOf(creatives.readOwnAsset(db(), { userId: m.id, organizationId: wx.orgId }, t.assetId, {}, { runtime: rt }));
    expect(err.code).toBe("NOT_FOUND");
    expect((await errOf(evidenceSvc.readEvidenceFile(db(), A(), randomUUID(), {}, { runtime: rt }))).code).toBe("NOT_FOUND");
  });
  it("storage disabled is a typed error", async () => {
    expect((await errOf(evidenceSvc.requestEvidenceUpload(db(), A(), wx.bookingId, { bookingLineId: wx.bookingLineId, mime: "image/png", sizeBytes: 10 }, {}, { runtime: null }))).code).toBe("STORAGE_DISABLED");
  });
});

// ---------------------------------------------------------------- reports

const FULL = { periodStart: "2031-01-01", periodEnd: "2031-01-07", loopSeconds: 100, operatingWindows: [{ startDate: "2031-01-01", endDate: "2031-01-07", startTime: "08:00", endTime: "18:00" }] };
let draft1: Awaited<ReturnType<typeof reports.createReportDraft>>;

describe("reports: drafts, revisions, publish and immutability", () => {
  it("drafts a screen report from recorded facts with statuses and bases", async () => {
    draft1 = await reports.createReportDraft(db(), A(), sx.bookingId, FULL, {}, { now: NOW });
    expect(draft1).toMatchObject({ status: "DRAFT", revision: 1, periodStart: "2031-01-01", periodEnd: "2031-01-07", publishedAt: null });
    const s = draft1.snapshot.screen!;
    expect(s.contractedSeconds).toMatchObject({ status: "KNOWN", value: 216_000 });
    expect(s.scheduledPlays).toMatchObject({ status: "KNOWN", value: 2160 });
    expect(s.coverageRatio).toMatchObject({ status: "KNOWN", value: 1 });
    // Distinct validated events in the window: 3 from the fixture, 1, 3, 1, 4 from later files.
    const expected = Number((await q(`SELECT count(*)::int n FROM delivery_event WHERE booking_line_id = $1 AND started_at >= '2031-01-01' AND completed_at <= '2031-01-07'`, [sx.bookingLineId])).rows[0].n);
    expect(s.completedPlays).toMatchObject({ status: "KNOWN", value: expected });
    expect(s.deliveryRate.status).toBe("KNOWN");
    expect(s.completedPlays.basis).toMatch(/not viewers, impressions or sales/);
    expect(draft1.sourceCoverage).toMatchObject({ expectedDeviceCount: 1, devicesWithCoverageCount: 1 });
    expect(JSON.stringify(draft1.sourceCoverage)).not.toContain(SENTINEL_GAP);
    expect(draft1.snapshot.wall).toBeNull();
  });
  it("shows 'Delivery count unavailable', never 0, for a booking with no logs", async () => {
    const lone = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
    await makeBookingLive(database.pool, lone);
    const d = await reports.createReportDraft(db(), A(), lone.bookingId, { ...FULL, loopSeconds: null, operatingWindows: [] }, {}, { now: NOW });
    const s = d.snapshot.screen!;
    expect(s.completedPlays).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(s.completedPlays.basis).toMatch(/Delivery count unavailable/);
    expect(s.scheduledPlays).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(s.deliveryRate).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(s.uptime).toMatchObject({ status: "UNAVAILABLE", value: null });
  });
  it("a wall booking's report lists accepted evidence dates, days covered and incidents, and no screen metrics", async () => {
    const accepted = (await q(`SELECT count(*)::int n FROM evidence WHERE status = 'APPROVED'`)).rows[0].n;
    expect(accepted).toBeGreaterThan(0);
    const d = await reports.createReportDraft(db(), A(), wx.bookingId, { periodStart: "2031-01-01", periodEnd: "2031-01-08" }, {}, { now: NOW });
    expect(d.snapshot.kind).toBe("WALL");
    expect(d.snapshot.screen).toBeNull();
    expect(d.snapshot.wall).toMatchObject({ postedOn: null, inspectionDates: ["2031-01-02"], removedOn: null });
    expect(d.snapshot.wall!.daysCovered).toMatchObject({ status: "UNAVAILABLE", value: null });
  });
  it("counts documented incident time and flags undocumented incidents", async () => {
    const inc = await insertRow(database.pool, "incident", { placement_id: sx.placementId, cause: "SYNTHETIC power cut", affected_from: "2031-01-02T09:00:00Z", affected_to: "2031-01-02T10:00:00Z", state: "RESOLVED", resolved_at: "2031-01-02T10:00:00Z", opened_at: "2031-01-02T09:00:00Z", created_by: sx.staffId });
    const d = await reports.createReportDraft(db(), A(), sx.bookingId, FULL, {}, { now: NOW });
    expect(d.snapshot.screen!.downtimeSeconds).toMatchObject({ status: "KNOWN", value: 3600 });
    expect(d.snapshot.screen!.uptime).toMatchObject({ status: "PARTIAL" });
    await insertRow(database.pool, "incident", { placement_id: sx.placementId, cause: "SYNTHETIC unknown interval", state: "OPEN", opened_at: "2031-01-03T09:00:00Z", created_by: sx.staffId });
    const d2 = await reports.createReportDraft(db(), A(), sx.bookingId, FULL, {}, { now: NOW });
    expect(d2.snapshot.screen!.downtimeSeconds).toMatchObject({ status: "PARTIAL", value: 3600 });
    expect(d2.snapshot.screen!.uptime.status).toBe("PARTIAL");
    expect(inc).toBeTruthy();
    await q(`DELETE FROM report WHERE id = $1`, [d.id]);
    await q(`DELETE FROM report WHERE id = $1`, [d2.id]);
  });
  it("validates the period and booking state", async () => {
    expect((await errOf(reports.createReportDraft(db(), A(), sx.bookingId, { ...FULL, periodEnd: "2031-02-01" }))).fields?.periodStart).toMatch(/contract dates/);
    expect((await errOf(reports.createReportDraft(db(), A(), sx.bookingId, { ...FULL, impressions: 9 }))).code).toBe("VALIDATION_ERROR");
    const confirmed = await insertBookingFixture(database.pool);
    expect((await errOf(reports.createReportDraft(db(), A(), confirmed.bookingId, FULL))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(reports.createReportDraft(db(), A(), randomUUID(), FULL))).code).toBe("NOT_FOUND");
  });
  it("publishing makes an immutable revision; stale and repeated publishes fail; publishing moves the booking version", async () => {
    const before = (await q(`SELECT version FROM booking WHERE id = $1`, [sx.bookingId])).rows[0].version;
    expect((await errOf(reports.publishReport(db(), A(), draft1.id, { expectedVersion: draft1.version + 3 }))).code).toBe("VERSION_CONFLICT");
    const pub = await reports.publishReport(db(), A(), draft1.id, { expectedVersion: draft1.version });
    expect(pub).toMatchObject({ status: "PUBLISHED", revision: 1 });
    expect(pub.publishedAt).toBeInstanceOf(Date);
    expect((await q(`SELECT version FROM booking WHERE id = $1`, [sx.bookingId])).rows[0].version).toBe(before + 1);
    expect((await errOf(reports.publishReport(db(), A(), draft1.id, { expectedVersion: pub.version }))).code).toBe("INVALID_TRANSITION");
    await expectPgError(q(`UPDATE report SET metrics_snapshot = '{}'::jsonb WHERE id = $1`, [draft1.id]), PG.integrity);
    await expectPgError(q(`UPDATE report SET status = 'DRAFT' WHERE id = $1`, [draft1.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM report WHERE id = $1`, [draft1.id]), PG.integrity);
    expect((await errOf(reports.publishReport(db(), A(), randomUUID(), { expectedVersion: 1 }))).code).toBe("NOT_FOUND");
  });
  it("a correction is a new revision of the same period, published separately; the old one stays", async () => {
    const d2 = await reports.createReportDraft(db(), A(), sx.bookingId, { ...FULL, loopSeconds: 50 }, {}, { now: NOW });
    expect(d2.revision).toBe(2);
    expect(d2.snapshot.screen!.scheduledPlays.value).toBe(4320);
    const other = await Promise.all([reports.createReportDraft(db(), A(), sx.bookingId, FULL, {}, { now: NOW }), reports.createReportDraft(db(), A(), sx.bookingId, FULL, {}, { now: NOW })]);
    expect(other.map((r) => r.revision).sort()).toEqual([3, 4]);
    await reports.publishReport(db(), A(), d2.id, { expectedVersion: d2.version });
    expect(Number((await q(`SELECT count(*)::int n FROM report WHERE booking_id = $1 AND status = 'PUBLISHED'`, [sx.bookingId])).rows[0].n)).toBe(2);
  });
});

// ---------------------------------------------------------------- portal

describe("portal visibility", () => {
  let owner: TestStaff;
  let viewer: TestStaff;
  let revoked: TestStaff;
  let foreign: TestStaff;
  let staffNotMember: TestStaff;
  beforeAll(async () => {
    owner = await join(sx.orgId, "ADVERTISER_ADMIN");
    viewer = await join(sx.orgId, "ADVERTISER_VIEWER");
    revoked = await join(sx.orgId, "ADVERTISER_ADMIN", "REVOKED");
    foreign = await join(wx.orgId, "ADVERTISER_ADMIN");
    staffNotMember = await makeStaff(database);
  });
  const claim = (u: TestStaff, org = sx.orgId) => ({ userId: u.id, organizationId: org });

  it("members and viewers see only own PUBLISHED reports; drafts never appear; current marks the newest revision", async () => {
    for (const u of [owner, viewer]) {
      const out = await reports.listPublishedReports(db(), claim(u), sx.bookingId);
      expect(out.available).toBe(true);
      expect(out.reports.map((r) => r.revision).sort()).toEqual([1, 2]);
      expect(out.reports.find((r) => r.revision === 2)!.current).toBe(true);
      expect(out.reports.find((r) => r.revision === 1)!.current).toBe(false);
    }
    const draftIds = (await q(`SELECT id FROM report WHERE booking_id = $1 AND status = 'DRAFT'`, [sx.bookingId])).rows.map((r) => r.id);
    expect(draftIds.length).toBeGreaterThan(0);
    const all = JSON.stringify(await reports.listPublishedReports(db(), claim(owner), sx.bookingId));
    for (const id of draftIds) expect(all).not.toContain(id);
  });
  it("a booking with no published report shows the honest empty state", async () => {
    const out = await reports.listPublishedReports(db(), claim(foreign, wx.orgId), wx.bookingId);
    expect(out).toEqual({ available: false, message: "Delivery reports will appear here once available.", reports: [] });
  });
  it("hides foreign, revoked, non-member and staff-without-membership callers behind the same 404", async () => {
    for (const [u, org] of [[foreign, wx.orgId], [revoked, sx.orgId], [staffNotMember, sx.orgId], [nonStaff, sx.orgId]] as const) {
      expect((await errOf(reports.listPublishedReports(db(), claim(u, org), sx.bookingId))).code, "list").toBe("NOT_FOUND");
      expect((await errOf(reports.downloadPublishedReport(db(), claim(u, org), sx.bookingId, draft1.id, "csv"))).code, "download").toBe("NOT_FOUND");
    }
    expect((await errOf(reports.listPublishedReports(db(), claim(foreign, wx.orgId), sx.bookingId))).code).toBe("NOT_FOUND");
    expect((await errOf(reports.listPublishedReports(db(), claim(owner), randomUUID()))).code).toBe("NOT_FOUND");
    expect((await errOf(reports.listPublishedReports(db(), { userId: "", organizationId: "x" }, sx.bookingId))).code).toBe("NOT_FOUND");
  });
  it("the DTO is an allowlist: no staff ids, internal ids, mapping, gap notes or device identifiers leak", async () => {
    const out = await reports.listPublishedReports(db(), claim(owner), sx.bookingId);
    for (const r of out.reports) expect(Object.keys(r)).toEqual([...PORTAL_REPORT_KEYS]);
    const text = JSON.stringify(out);
    for (const secret of [admin.id, sx.bookingId, sx.bookingLineId, sx.placementId, versionId, SENTINEL_COLUMN, SENTINEL_GAP, "synthetic-cms", "sourceSystem", "fileSha256", "SYNTH-DEVICE", "SYNTH-EVT", "event_id", sx.staffId, "published_by", "publishedBy"]) expect(text, secret).not.toContain(secret);
    const keys: string[] = [];
    JSON.parse(text, function (k, v) {
      if (k) keys.push(k);
      return v;
    });
    expect(keys.filter((k) => /impression|audience|viewer|reach|footfall|sales|conversion/i.test(k))).toEqual([]);
  });
  it("downloads a generated attachment-ready summary of a published report only, in html or csv", async () => {
    const rev1 = (await reports.listPublishedReports(db(), claim(owner), sx.bookingId)).reports.find((r) => r.revision === 1)!;
    const csv = await reports.downloadPublishedReport(db(), claim(viewer), sx.bookingId, rev1.id, "csv");
    expect(csv).toMatchObject({ contentType: "text/csv; charset=utf-8", filename: `delivery-report-${rev1.id}.csv` });
    expect(csv.body).toContain("Completed plays (device log)");
    const html = await reports.downloadPublishedReport(db(), claim(owner), sx.bookingId, rev1.id, "html");
    expect(html.contentType).toMatch(/^text\/html/);
    expect(html.body).not.toMatch(/<script/);
    expect((await errOf(reports.downloadPublishedReport(db(), claim(owner), sx.bookingId, draft1.id === rev1.id ? randomUUID() : (await q(`SELECT id FROM report WHERE status = 'DRAFT' AND booking_id = $1 LIMIT 1`, [sx.bookingId])).rows[0].id, "csv"))).code).toBe("NOT_FOUND");
    expect((await errOf(reports.downloadPublishedReport(db(), claim(owner), sx.bookingId, rev1.id, "pdf"))).code).toBe("VALIDATION_ERROR");
  });
});

// ---------------------------------------------------------------- B5 gate

describe("B5 completion gate", () => {
  const AFTER = new Date("2031-01-09T00:00:00Z");
  const ver = async (id: string) => Number((await q(`SELECT version FROM booking WHERE id = $1`, [id])).rows[0].version);
  const complete = (id: string) => async () => ops.transitionBooking(db(), A(), id, { target: "COMPLETED", expectedVersion: await ver(id) }, {}, { now: AFTER });

  it("blocks completion without a published report or an exception, and a draft, a partial-period or an all-unavailable report does not open the gate", async () => {
    const a = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
    await makeBookingLive(database.pool, a);
    expect(await reportEvidenceForBooking(db(), a.bookingId)).toMatchObject({ approved: false, source: "NONE" });
    const blocked = await errOf(complete(a.bookingId)());
    expect(blocked.code).toBe("TRANSITION_BLOCKED");
    expect(Object.keys(blocked.fields ?? {})).toContain("REPORT_EVIDENCE_NOT_APPROVED");
    // A DRAFT does not open the gate.
    const d = await reports.createReportDraft(db(), A(), a.bookingId, { periodStart: "2031-01-01", periodEnd: "2031-01-08" }, {}, { now: NOW });
    expect(await reportEvidenceForBooking(db(), a.bookingId)).toMatchObject({ approved: false });
    // Published for the whole contract, but every figure is unavailable (no logs): still blocked.
    await reports.publishReport(db(), A(), d.id, { expectedVersion: d.version });
    expect(d.snapshot.screen!.completedPlays.status).toBe("UNAVAILABLE");
    expect(await reportEvidenceForBooking(db(), a.bookingId)).toMatchObject({ approved: false, source: "NONE" });
    expect((await errOf(complete(a.bookingId)())).code).toBe("TRANSITION_BLOCKED");
  });
  it("passes with a published report that spans the contract and states a figure, and not with a one-day period", async () => {
    // sx has imported logs. Earlier tests published 2031-01-01..2031-01-07, one day short of the contract end (2031-01-08).
    expect(await reportEvidenceForBooking(db(), sx.bookingId)).toMatchObject({ approved: false, source: "NONE" });
    const d = await reports.createReportDraft(db(), A(), sx.bookingId, { periodStart: "2031-01-01", periodEnd: "2031-01-08" }, {}, { now: NOW });
    expect(d.snapshot.screen!.completedPlays.status).not.toBe("UNAVAILABLE");
    await reports.publishReport(db(), A(), d.id, { expectedVersion: d.version });
    expect(await reportEvidenceForBooking(db(), sx.bookingId)).toMatchObject({ approved: true, source: "MODULE" });
    const view = await ops.getBookingOperations(db(), A(), sx.bookingId, { now: AFTER });
    expect(view.reportEvidence).toMatchObject({ approved: true, source: "MODULE" });
  });
  it("keeps the audited exception: a reason is required and it passes the gate", async () => {
    const b = await insertBookingFixture(database.pool);
    await makeBookingLive(database.pool, b);
    expect((await errOf(ops.recordGateRecord(db(), A(), b.bookingId, "REPORT_EVIDENCE", { expectedVersion: await ver(b.bookingId), reason: " " }, {}, { now: AFTER }))).code).toBe("VALIDATION_ERROR");
    await ops.recordGateRecord(db(), A(), b.bookingId, "REPORT_EVIDENCE", { expectedVersion: await ver(b.bookingId), reason: "SYNTHETIC: no usable vendor logs" }, {}, { now: AFTER });
    expect(await reportEvidenceForBooking(db(), b.bookingId)).toMatchObject({ approved: true, source: "EXCEPTION" });
    expect((await complete(b.bookingId)()).data.status).toBe("COMPLETED");
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'BOOKING_REPORT_EXCEPTION_RECORDED'`)).rows;
    expect(JSON.stringify(audit)).not.toMatch(/no usable vendor logs/);
  });
});

describe("hasPublishedReport on stored snapshots", () => {
  const met = (status: unknown) => ({ status, value: null });
  const good = { screen: { completedPlays: met("KNOWN"), coverageRatio: met("UNAVAILABLE") }, wall: null };
  const insertPublished = (bookingId: string, snapshot: unknown, extra: Record<string, unknown> = {}) =>
    insertRow(database.pool, "report", {
      booking_id: bookingId,
      period_start: "2031-01-01",
      period_end: "2031-01-08",
      source_coverage: JSON.stringify({ note: "SYNTHETIC" }),
      metrics_snapshot: JSON.stringify(snapshot),
      status: "PUBLISHED",
      approved_by: admin.id,
      approved_at: NOW.toISOString(),
      published_by: admin.id,
      published_at: NOW.toISOString(),
      ...extra,
    });
  const fresh = async () => {
    const b = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
    return b.bookingId;
  };
  it("returns null, without throwing, for malformed or unknown snapshot shapes", async () => {
    const shapes: unknown[] = [null, 5, "KNOWN", [], {}, { screen: null, wall: null }, { screen: {} }, { screen: { completedPlays: "KNOWN" } },
      { screen: { completedPlays: null, coverageRatio: null } }, { wall: { daysCovered: [] } }, { screen: { completedPlays: met("known"), coverageRatio: met("DONE") } }, { screen: { completedPlays: met(1), coverageRatio: met(true) } }];
    for (const [i, snap] of shapes.entries()) {
      const id = await fresh();
      await insertPublished(id, snap);
      expect(await hasPublishedReport(db(), id), `shape ${i}`).toBeNull();
    }
  });
  it("does not qualify when every figure is UNAVAILABLE", async () => {
    const id = await fresh();
    await insertPublished(id, { screen: { completedPlays: met("UNAVAILABLE"), coverageRatio: met("UNAVAILABLE") }, wall: null });
    expect(await hasPublishedReport(db(), id)).toBeNull();
  });
  it("does not qualify when the report does not span the whole contract", async () => {
    const id = await fresh();
    await insertPublished(id, good, { period_end: "2031-01-07" });
    expect(await hasPublishedReport(db(), id)).toBeNull();
    const id2 = await fresh();
    await insertPublished(id2, good, { period_start: "2031-01-02" });
    expect(await hasPublishedReport(db(), id2)).toBeNull();
  });
  it("ignores a DRAFT even with a good snapshot", async () => {
    const id = await fresh();
    await insertPublished(id, good, { status: "DRAFT", approved_by: null, approved_at: null, published_by: null, published_at: null });
    expect(await hasPublishedReport(db(), id)).toBeNull();
  });
  it("qualifies with a valid published report, even beside a malformed one", async () => {
    const id = await fresh();
    await insertPublished(id, { screen: 5 });
    await insertPublished(id, good, { revision: 2 });
    expect(await hasPublishedReport(db(), id)).toMatchObject({ publishedAt: expect.any(Date) });
    const w = await fresh();
    await insertPublished(w, { screen: null, wall: { daysCovered: met("PARTIAL") } });
    expect(await hasPublishedReport(db(), w)).not.toBeNull();
  });
});

// ---------------------------------------------------------------- authorization, audit, schema hygiene

describe("authorization and hygiene", () => {
  it("every service method refuses inactive staff and non-staff and writes nothing", async () => {
    const tables = ["delivery_event", "ingestion_batch", "delivery_coverage", "evidence", "report", "file_asset", "delivery_device_map", "delivery_creative_map", "audit_event"];
    const before = await Promise.all(tables.map(count));
    const id = randomUUID();
    const rd = { runtime: rt, now: NOW };
    for (const c of [{ userId: inactive.id }, { userId: nonStaff.id }, { userId: "" }]) {
      const calls: Array<[string, () => Promise<unknown>]> = [
        ["import dry", () => svc.importDeliveryLog(db(), c, req("dry_run"), {}, { now: NOW })],
        ["import apply", () => svc.importDeliveryLog(db(), c, req("apply", fixtureCsv, { previewToken: "0".repeat(64) }), {}, { now: NOW })],
        ["batches", () => svc.listImportBatches(db(), c, {})],
        ["mappings", () => svc.listMappings(db(), c)],
        ["create mapping", () => svc.createMapping(db(), c, { kind: "DEVICE", sourceSystem: "s", deviceRef: "d", placementId: sx.placementId })],
        ["deactivate", () => svc.deactivateMapping(db(), c, id, { kind: "DEVICE" })],
        ["upload token", () => evidenceSvc.requestEvidenceUpload(db(), c, wx.bookingId, { bookingLineId: wx.bookingLineId, mime: "image/png", sizeBytes: 5 }, {}, rd)],
        ["record evidence", () => evidenceSvc.recordEvidence(db(), c, wx.bookingId, evBody(id, wx), {}, rd)],
        ["review evidence", () => evidenceSvc.reviewEvidence(db(), c, id, { decision: "ACCEPT", expectedVersion: 1 })],
        ["read evidence", () => evidenceSvc.readEvidenceFile(db(), c, id, {}, rd)],
        ["draft", () => reports.createReportDraft(db(), c, sx.bookingId, FULL)],
        ["publish", () => reports.publishReport(db(), c, id, { expectedVersion: 1 })],
        ["booking delivery", () => reports.getBookingDelivery(db(), c, sx.bookingId)],
      ];
      for (const [name, run] of calls) expect((await errOf(run())).code, name).toBe("FORBIDDEN");
    }
    expect(await Promise.all(tables.map(count))).toEqual(before);
  });
  it("staff read of a booking's delivery lists evidence and all report revisions", async () => {
    const d = await reports.getBookingDelivery(db(), A(), sx.bookingId);
    expect(d.lines).toHaveLength(1);
    expect(d.reports.some((r) => r.status === "DRAFT")).toBe(true);
    expect(d.expectedDevices).toEqual(["SYNTH-DEVICE-1"]);
    const w = await reports.getBookingDelivery(db(), A(), wx.bookingId);
    expect(w.evidence.length).toBeGreaterThan(0);
  });
  it("audit rows of every B9 action carry no raw log rows, free text, tokens or file bytes", async () => {
    const rows = (await q(`SELECT action, metadata::text AS m FROM audit_event WHERE action LIKE 'DELIVERY_%' OR action LIKE 'EVIDENCE_%' OR action LIKE 'REPORT_%'`)).rows;
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows) expect(r.m, r.action).not.toMatch(/SYNTH-|SENTINEL|event_id|\"token\"/i);
  });
  it("no table in the delivery model has an audience, viewer, impression, reach or sales column", async () => {
    const cols = (await q(`SELECT table_name, column_name FROM information_schema.columns WHERE table_name IN ('delivery_event','evidence','report','ingestion_batch','delivery_coverage','delivery_device_map','delivery_creative_map')`)).rows;
    expect(cols.length).toBeGreaterThan(50);
    expect(cols.filter((c) => /(^|_)(views?|viewers?|audience|impressions?|reach|footfall|sales|conversions?|demographics?)(_|$)/i.test(c.column_name))).toEqual([]);
  });
  it("deactivated staff lose access mid-flight: a deactivated admin cannot publish", async () => {
    const tmp = await makeStaff(database);
    const d = await reports.createReportDraft(db(), { userId: tmp.id }, sx.bookingId, { ...FULL, loopSeconds: 25 }, {}, { now: NOW });
    await deactivate(database, tmp.id);
    expect((await errOf(reports.publishReport(db(), { userId: tmp.id }, d.id, { expectedVersion: d.version }))).code).toBe("FORBIDDEN");
  });
});

describe("import after a mapping fix", () => {
  it("binds the token to the active mappings: fixing a device mapping and re-running the same file imports the rows", async () => {
    const content = csvOf(["SYNTH-EVT-0900"], "SYNTH-DEVICE-9", "2031-01-03T09:00:00Z");
    const before = await dry(content);
    expect(before).toMatchObject({ rowsAccepted: 0, rejectCounts: { UNKNOWN_DEVICE: 1 } });
    const first = (await svc.importDeliveryLog(db(), A(), req("apply", content, { previewToken: before.previewToken }), {}, { now: NOW })) as ImportResult;
    expect(first).toMatchObject({ replayed: false, rowsInserted: 0 });
    const m = await svc.createMapping(db(), A(), { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-9", placementId: sx.placementId });
    const after = await dry(content);
    expect(after.rowsAccepted).toBe(1);
    expect(after.previewToken).not.toBe(before.previewToken);
    // The token from before the fix no longer applies.
    expect((await errOf(svc.importDeliveryLog(db(), A(), req("apply", content, { previewToken: before.previewToken }), {}, { now: NOW }))).fields?.previewToken).toBeTruthy();
    const second = (await svc.importDeliveryLog(db(), A(), req("apply", content, { previewToken: after.previewToken }), {}, { now: NOW })) as ImportResult;
    expect(second).toMatchObject({ replayed: false, rowsInserted: 1 });
    expect(second.batchId).not.toBe(first.batchId);
    // The same state replays.
    expect(await apply(content)).toMatchObject({ replayed: true, batchId: second.batchId });
    await svc.deactivateMapping(db(), A(), m.id, { kind: "DEVICE" });
  });
});
