import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, ORIGIN, type TestStaff } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { insertApprovedVersion, insertBookingFixture, insertRow, makeBookingLive } from "./helpers/release-b";
import { statementBooking, statementSite, verifiedPayment } from "./helpers/settlements";
import { paymentBody, verifyBody } from "./helpers/billing";
import { makePng, pngChunk } from "../../src/modules/creatives/fixtures";
import { createMapping } from "../../src/modules/delivery/service";
import { sha256Hex } from "../../src/modules/creatives/pure";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as orgsRoute from "../../src/app/api/v1/admin/organizations/route";
import * as inviteRoute from "../../src/app/api/v1/admin/organizations/[id]/invite/route";
import * as paymentsRoute from "../../src/app/api/v1/admin/invoices/[id]/payments/route";
import * as verifyRoute from "../../src/app/api/v1/admin/payments/[id]/verify/route";
import * as tokenRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/upload-token/route";
import * as completeRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/complete/route";
import * as testUploadRoute from "../../src/app/api/v1/portal/assets/[id]/test-upload/route";
import * as assetRoute from "../../src/app/api/v1/portal/assets/[id]/route";
import * as importRoute from "../../src/app/api/v1/admin/delivery/import/route";
import * as reportsRoute from "../../src/app/api/v1/admin/bookings/[id]/reports/route";
import * as publishRoute from "../../src/app/api/v1/admin/reports/[id]/publish/route";
import * as portalDownloadRoute from "../../src/app/api/v1/portal/bookings/[id]/reports/[reportId]/download/route";
import * as settlementsRoute from "../../src/app/api/v1/admin/settlements/route";
import * as approveRoute from "../../src/app/api/v1/admin/settlements/[id]/approve/route";
import * as payoutRoute from "../../src/app/api/v1/admin/settlements/[id]/record-payout/route";
import * as agreementsRoute from "../../src/app/api/v1/admin/sites/[id]/agreements/route";

/**
 * Release B journey with sentinel values in every sensitive input. After the journey, every captured console line and every audit_event
 * row (all columns, as JSON) is scanned: no personal data, tokens, payment references, file bytes or raw log rows may appear.
 * The sentinels are asserted to exist in their legitimate tables first, so the scan cannot pass vacuously.
 */
const S = {
  inviteEmail: "sentinel-invitee-7f3a@example.test",
  billingContact: "SENTINEL-BILLING-CONTACT-0xA1",
  payRef: "SENTINEL-PAYREF-884213",
  clearance: "SENTINEL-CLEARANCE-5521",
  fileBytes: "SENTINEL-FILE-BYTES-ZZ91",
  rawRow: "SENTINEL-RAWROW-EVT-0001",
  payout: "SENTINEL-PAYOUT-REF-4410",
  agreement: "SENTINEL-AGREEMENT-REF-77",
  note: "SENTINEL-PRIVATE-NOTE-31",
};
const NOW = new Date("2031-01-07T12:00:00Z");
const mapping = { sourceSystem: "synthetic-cms", columns: { eventId: "event_id", deviceRef: "device_id", creativeRef: "creative_id", startedAt: "started_at", duration: "duration_s", outcome: "result" }, time: { format: "ISO8601", timezone: "UTC" }, durationUnit: "SECONDS", completedValues: ["completed"], assumeAllCompleted: false };

let database: TestDatabase;
let admin: TestStaff;
const lines: string[] = [];
type Json = { data?: any; error?: { code: string }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
let restore: Array<() => void> = [];
const secrets: string[] = [];

beforeAll(async () => {
  database = await createMigratedDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true", CREATIVE_STORAGE_MODE: "test", RATE_LIMIT_HMAC_SECRET: "r".repeat(40) });
  admin = await makeStaff(database);
  const capture = (...args: unknown[]) => void lines.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}\n${a.stack}` : typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "));
  restore = (["log", "info", "warn", "error", "debug"] as const).map((m) => {
    const spy = vi.spyOn(console, m).mockImplementation(capture);
    return () => spy.mockRestore();
  });
  for (const stream of [process.stdout, process.stderr]) {
    const original = stream.write.bind(stream);
    // Only lines that look like application output are kept; the vitest reporter writes elsewhere.
    stream.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (typeof chunk === "string" && chunk.includes(`"level":`)) lines.push(chunk);
      return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write;
    restore.push(() => (stream.write = original as typeof stream.write));
  }
});
afterAll(async () => {
  for (const r of restore) r();
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "RATE_LIMIT_HMAC_SECRET"]) delete process.env[k];
  vi.useRealTimers();
  await closeAppDb();
  await database.drop();
});

describe("full Release B journey leaves no sensitive value in logs or audit", () => {
  it("runs the journey through the real routes", async () => {
    const c = { cookie: admin.cookie };
    // 1. organization, invitation (the token is returned once and must never be logged or audited)
    const org = await callRoute(orgsRoute.POST, "POST", "/x", { ...c, body: { displayName: "SYNTHETIC Journey Org", billingName: "SYNTHETIC Billing", billingContact: S.billingContact } });
    expect(org.status).toBe(201);
    const orgId = (await json(org)).data.id as string;
    const inv = await callRoute(inviteRoute.POST, "POST", "/x", { ...c, body: { email: S.inviteEmail, role: "ADVERTISER_ADMIN" } }, { id: orgId });
    expect(inv.status).toBe(201);
    const invBody = (await json(inv)).data as Record<string, unknown>;
    const inviteToken = Object.values(invBody).find((v) => typeof v === "string" && /^[A-Za-z0-9_-]{43,}$/.test(v)) as string | undefined;
    if (inviteToken) secrets.push(inviteToken);
    secrets.push(S.inviteEmail, S.billingContact);

    // 2. a live screen booking with an issued invoice; payment reported and verified with sentinel references
    const sx = await insertBookingFixture(database.pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
    await makeBookingLive(database.pool, sx);
    const versionId = await insertApprovedVersion(database.pool, sx);
    const owner = await makeStaff(database, { asStaff: false });
    await insertRow(database.pool, "membership", { organization_id: sx.orgId, user_id: owner.id, role: "ADVERTISER_ADMIN" });
    const invoiceId = await insertRow(database.pool, "invoice", { booking_id: sx.bookingId, reference: `INV-${randomUUID().slice(0, 8)}`, terms_snapshot: "{}", tax_snapshot: "{}", subtotal_pesewas: 1000, tax_pesewas: 0, total_pesewas: 1000, issued_by: sx.staffId });
    const rec = await callRoute(paymentsRoute.POST, "POST", "/x", { ...c, body: paymentBody(1000, { reference: S.payRef }) }, { id: invoiceId });
    expect(rec.status).toBe(201);
    const payment = (await json(rec)).data.payments[0] as { id: string; version: number };
    const ver = await callRoute(verifyRoute.POST, "POST", "/x", { ...c, body: verifyBody(payment.version, { clearanceRef: S.clearance }) }, { id: payment.id });
    expect(ver.status).toBe(200);
    // a rejected duplicate (failure path) with the same reference
    expect((await callRoute(paymentsRoute.POST, "POST", "/x", { ...c, body: paymentBody(1000, { reference: S.payRef }) }, { id: invoiceId })).status).toBeGreaterThanOrEqual(400);
    secrets.push(S.payRef, S.clearance);

    // 3. creative upload with a sentinel inside the file bytes
    const png = makePng(64, 48, [pngChunk("tEXt", Buffer.from(`Comment\0${S.fileBytes}`, "latin1"))]);
    const tr = await callRoute(tokenRoute.POST, "POST", "/x", { cookie: owner.cookie, body: { mime: "image/png", sizeBytes: png.length, rightsAcknowledged: true } }, { id: sx.bookingId });
    expect(tr.status).toBe(201);
    const tok = (await json(tr)).data;
    const headers = new Headers({ authorization: `Bearer ${tok.token}`, "content-type": "application/octet-stream" });
    requestHeaders.current = headers;
    const put = await testUploadRoute.PUT(new Request(`${ORIGIN}/x?key=${encodeURIComponent(tok.storageKey)}`, { method: "PUT", headers, body: new Uint8Array(png) }), { params: Promise.resolve({ id: tok.assetId }) });
    expect(put.status).toBe(204);
    const done = await callRoute(completeRoute.POST, "POST", "/x", { cookie: owner.cookie, body: { assetId: tok.assetId, rightsAcknowledged: true } }, { id: sx.bookingId });
    expect(done.status).toBe(200);
    expect((await callRoute(assetRoute.GET, "GET", "/x", { cookie: owner.cookie }, { id: tok.assetId })).status).toBe(200);
    secrets.push(S.fileBytes, tok.token, tok.storageKey, Buffer.from(png).toString("base64").slice(0, 40), sha256Hex(png));

    // 4. delivery log import (raw rows hold the sentinel), dry run then apply, plus a failing import
    await createMapping(database.db as never, { userId: admin.id }, { kind: "DEVICE", sourceSystem: "synthetic-cms", deviceRef: "SYNTH-DEVICE-1", placementId: sx.placementId });
    await createMapping(database.db as never, { userId: admin.id }, { kind: "CREATIVE", sourceSystem: "synthetic-cms", vendorCreativeId: "SYNTH-CREATIVE-A", creativeVersionId: versionId });
    const csv = `event_id,device_id,creative_id,started_at,duration_s,result\r\n${S.rawRow},SYNTH-DEVICE-1,SYNTH-CREATIVE-A,2031-01-02T08:00:00Z,10,completed\r\n${S.rawRow}-B,SYNTH-DEVICE-1,SYNTH-CREATIVE-A,2031-01-02T08:01:40Z,10,completed\r\nSENTINEL-BADROW-9,SYNTH-DEVICE-1,SYNTH-CREATIVE-A,not-a-time,x,completed\r\n`;
    const body = (mode: string, extra: Record<string, unknown> = {}) => ({ mode, format: "CSV", content: csv, mapping, coverage: { start: "2031-01-01T00:00:00Z", end: "2031-01-07T12:00:00Z", gaps: [], deviceRefs: [] }, ...extra });
    const dry = await callRoute(importRoute.POST, "POST", "/x", { ...c, body: body("dry_run") });
    expect(dry.status).toBe(200);
    const preview = (await json(dry)).data;
    const applied = await callRoute(importRoute.POST, "POST", "/x", { ...c, body: body("apply", { previewToken: preview.previewToken }) });
    expect(applied.status).toBe(200);
    expect((await callRoute(importRoute.POST, "POST", "/x", { ...c, body: { mode: "apply", content: csv } })).status).toBeGreaterThanOrEqual(400);
    secrets.push(S.rawRow, "SENTINEL-BADROW-9", preview.previewToken);

    // 5. report, publish, member download
    const dr = await callRoute(reportsRoute.POST, "POST", "/x", { ...c, body: { periodStart: "2031-01-01", periodEnd: "2031-01-07", loopSeconds: 100, operatingWindows: [{ startDate: "2031-01-01", endDate: "2031-01-07", startTime: "08:00", endTime: "18:00" }] } }, { id: sx.bookingId });
    expect(dr.status).toBe(201);
    const draft = (await json(dr)).data;
    expect((await callRoute(publishRoute.POST, "POST", "/x", { ...c, body: { expectedVersion: draft.version } }, { id: draft.id })).status).toBe(200);
    expect((await callRoute(portalDownloadRoute.GET, "GET", "/x?format=csv", { cookie: owner.cookie }, { id: sx.bookingId, reportId: draft.id })).status).toBe(200);

    // 6. host statement with agreement, approval and manual payout
    const site = await statementSite(database.pool);
    const sb = await statementBooking(database.pool, { staffId: admin.id }, [{ placementId: site.screenId, media: 10_001 }]);
    await verifiedPayment(database.pool, sb.invoiceId, admin.id, 10_001, "2024-03-10T09:00:00Z", "SENTINEL-HOSTPAYREF-9001");
    const ag = await callRoute(agreementsRoute.POST, "POST", "/x", { ...c, body: { shareBps: 2500, effectiveFrom: "2024-01-01", agreementReference: S.agreement, signedOn: "SYNTHETIC", signedConfirmed: true, allocationMethod: "SYNTHETIC pro rata" } }, { id: site.siteId });
    expect(ag.status).toBe(201);
    const made = await callRoute(settlementsRoute.POST, "POST", "/x", { ...c, body: { siteId: site.siteId, period: "2024-03" } });
    expect(made.status).toBe(201);
    const st = (await json(made)).data.settlement;
    const ok = await callRoute(approveRoute.POST, "POST", "/x", { ...c, body: { expectedVersion: st.version, expectedInputHash: st.inputHash } }, { id: st.id });
    expect(ok.status).toBe(200);
    const approved = (await json(ok)).data;
    const paid = await callRoute(payoutRoute.POST, "POST", "/x", { ...c, body: { expectedVersion: approved.version, method: "MOMO", externalReference: S.payout, paidOn: "2024-04-10", amountPesewas: "2500" } }, { id: st.id });
    expect(paid.status).toBe(200);
    secrets.push(S.payout, "SENTINEL-HOSTPAYREF-9001", admin.cookie, owner.cookie);

    // 7. failure paths that log: unknown ids and a malformed body
    await callRoute(paymentsRoute.POST, "POST", "/x", { ...c, rawBody: "{nope" }, { id: invoiceId });
    expect((await callRoute(verifyRoute.POST, "POST", "/x", { ...c, body: verifyBody(1, { clearanceRef: S.clearance }) }, { id: randomUUID() })).status).toBe(404);
  });

  it("the sentinels really are stored where they belong (so the scans below can fail)", async () => {
    expect((await q(`SELECT count(*)::int n FROM payment_record WHERE reference = $1`, [S.payRef])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM delivery_event WHERE external_event_id = $1`, [S.rawRow])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM invitation`)).rows[0].n).toBeGreaterThan(0);
    expect((await q(`SELECT count(*)::int n FROM organization WHERE billing_contact = $1`, [S.billingContact])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM host_agreement WHERE agreement_reference = $1`, [S.agreement])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM audit_event`)).rows[0].n).toBeGreaterThan(10);
  });

  it("the capture works: an application log line is seen (so a clean scan is meaningful)", async () => {
    const { logEvent } = await import("../../src/lib/logger");
    logEvent("warn", "capture self-test", { event: "capture_self_test" });
    const index = lines.findIndex((l) => l.includes("capture_self_test"));
    expect(index).toBeGreaterThan(-1);
    lines.splice(index, 1);
  });

  it("no captured log line contains a sentinel, token, session cookie, payment reference, file byte marker or raw log row", () => {
    expect(secrets.length).toBeGreaterThan(10);
    const text = lines.join("\n");
    for (const secret of secrets) expect(text, `log contains ${secret.slice(0, 18)}...`).not.toContain(secret);
    expect(text).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{20,}/);
    expect(text).not.toMatch(/\b(select|insert into|update)\b .* (from|values|set)\b/i);
  });

  it("no audit_event row (any column) contains a sentinel, token, payment reference, file byte marker or raw log row", async () => {
    const rows = (await q(`SELECT row_to_json(a)::text AS t FROM audit_event a`)).rows.map((r) => r.t as string);
    const text = rows.join("\n");
    for (const secret of secrets) expect(text, `audit contains ${secret.slice(0, 18)}...`).not.toContain(secret);
    // Generic shape checks: no email addresses, no long opaque tokens, no storage keys.
    expect(text).not.toMatch(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
    expect(text).not.toMatch(/"(token|storage_key|storageKey|sha256|reference_raw|externalReference|rawRow|content)"\s*:/);
  });

  it("the outbox holds no payment reference, token or file bytes either", async () => {
    const text = (await q(`SELECT row_to_json(o)::text AS t FROM outbox o`)).rows.map((r) => r.t).join("\n");
    for (const secret of [S.payRef, S.clearance, S.fileBytes, S.rawRow, S.payout]) expect(text).not.toContain(secret);
  });
});

// Used by other suites: the committed synthetic log fixture must stay free of anything that looks like a real person.
describe("synthetic fixtures", () => {
  it("contain only synthetic markers", () => {
    const text = readFileSync(new URL("../fixtures/synthetic-screen-log.csv", import.meta.url), "utf8");
    expect(text).not.toMatch(/@/);
  });
});
