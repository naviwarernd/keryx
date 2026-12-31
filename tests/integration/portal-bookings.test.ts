import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, ORIGIN, unverify, type TestStaff } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { insertBookingFixture, insertFileAsset, insertOrganization, insertRow, SHA, type BookingFixture } from "./helpers/release-b";
import { FORBIDDEN_PORTAL_KEYS, PORTAL_BOOKING_DETAIL_KEYS, PORTAL_BOOKING_SUMMARY_KEYS } from "../../src/modules/portal/types";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as listRoute from "../../src/app/api/v1/portal/bookings/route";
import * as detailRoute from "../../src/app/api/v1/portal/bookings/[id]/route";
import * as renewalRoute from "../../src/app/api/v1/portal/bookings/[id]/renewal/route";
import { getDb } from "../../src/db/client";
import { blockersFor } from "../../src/modules/bookings/operations";
import { findBookingRow } from "../../src/modules/bookings/repo";
import { getPortalBooking, listPortalBookings } from "../../src/modules/portal/service";

const SENTINEL = "SENTINEL-INTERNAL-VALUE";
let database: TestDatabase;
let admin: TestStaff;
let nonMember: TestStaff;
let owner: TestStaff;
let viewer: TestStaff;
let revoked: TestStaff;
let foreign: TestStaff;
let multi: TestStaff;
let fx: BookingFixture;
let other: BookingFixture;
let third: BookingFixture;

type Json = { data?: any; error?: { code: string; message: string; fields?: Record<string, string> }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
const tables = ["lead", "outbox", "audit_event", "idempotency", "rate_limit_window", "booking", "reservation", "creative_version", "file_asset"];
const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await count(t)])));
const get = (cookie: string | undefined, id?: string, query = "") =>
  id ? callRoute(detailRoute.GET, "GET", `/api/v1/portal/bookings/${id}${query}`, { cookie }, { id }) : callRoute(listRoute.GET, "GET", `/api/v1/portal/bookings${query}`, { cookie });
const asClaim = (userId: string, organizationId: string) => ({ userId, organizationId });

async function join(orgId: string, role: string, status = "ACTIVE"): Promise<TestStaff> {
  const u = await makeStaff(database, { asStaff: false });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: u.id, role, status });
  return u;
}

/** An ISSUED invoice and payment helpers (raw rows, like billing-db.test.ts). The payment state machine is the database's own. */
let n = 0;
async function invoiceFor(b: BookingFixture, total = 1000): Promise<string> {
  return insertRow(database.pool, "invoice", {
    booking_id: b.bookingId,
    reference: `INV-${Math.random().toString(36).slice(2, 10).toUpperCase()}`,
    terms_snapshot: JSON.stringify({ contractRef: SENTINEL }),
    tax_snapshot: JSON.stringify({ note: SENTINEL }),
    subtotal_pesewas: total,
    tax_pesewas: 0,
    total_pesewas: total,
    issued_by: b.staffId,
  });
}
const report = (invoiceId: string, amount: number) =>
  insertRow(database.pool, "payment_record", { invoice_id: invoiceId, method: "BANK", provider: `${SENTINEL}-BANK`, reference: `${SENTINEL}-R${++n}`, normalized_reference: `${SENTINEL}-R${n}`, amount_pesewas: amount, reported_at: new Date().toISOString() });
async function verify(b: BookingFixture, invoiceId: string, amount: number): Promise<string> {
  const id = await report(invoiceId, amount);
  await q(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now(), clearance_ref = $3, version = version + 1 WHERE id = $1`, [id, b.staffId, SENTINEL]);
  return id;
}
const setStatus = async (b: BookingFixture, ...steps: string[]) => {
  for (const s of steps) {
    if (s === "SCHEDULED") await q(`INSERT INTO booking_schedule (booking_id, operating_window, device_reference, recorded_by) SELECT $1, '06:00-22:00', 'SYNTHETIC-DEVICE', $2 WHERE NOT EXISTS (SELECT 1 FROM booking_schedule WHERE booking_id = $1)`, [b.bookingId, b.staffId]);
    if (s === "LIVE") await q(`INSERT INTO booking_activation (booking_id, activated_at, confirmed_by, evidence_note) SELECT $1, now(), $2, 'SYNTHETIC evidence' WHERE NOT EXISTS (SELECT 1 FROM booking_activation WHERE booking_id = $1)`, [b.bookingId, b.staffId]);
    await q(`UPDATE booking SET status = $2 WHERE id = $1`, [b.bookingId, s]);
  }
};

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.ENABLE_PILOT_PORTAL = "true";
  process.env.CREATIVE_STORAGE_MODE = "test";
  // getEnv() parses process.env once per process: set the limiter secret before the first request.
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  admin = await makeStaff(database);
  nonMember = await makeStaff(database, { asStaff: false });
  fx = await insertBookingFixture(database.pool);
  other = await insertBookingFixture(database.pool);
  third = await insertBookingFixture(database.pool);
  owner = await join(fx.orgId, "ADVERTISER_ADMIN");
  viewer = await join(fx.orgId, "ADVERTISER_VIEWER");
  revoked = await join(fx.orgId, "ADVERTISER_ADMIN", "REVOKED");
  foreign = await join(other.orgId, "ADVERTISER_ADMIN");
  multi = await join(fx.orgId, "ADVERTISER_ADMIN");
  await insertRow(database.pool, "membership", { organization_id: other.orgId, user_id: multi.id, role: "ADVERTISER_VIEWER", status: "ACTIVE" });
  // Sentinel values in every private column a portal DTO must never show.
  await q(`UPDATE site SET internal_name = $2, private_address = $2, private_contact = $2, latitude = 5.6, longitude = -0.2 WHERE id = $1`, [fx.siteId, SENTINEL]);
  await q(`UPDATE organization SET billing_contact = $2, billing_name = $2 WHERE id = $1`, [fx.orgId, SENTINEL]);
});
afterAll(async () => {
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "RATE_LIMIT_HMAC_SECRET"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

const walkKeys = (value: unknown, path = ""): string[] => {
  if (Array.isArray(value)) return value.flatMap((v) => walkKeys(v, path));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => [`${path}${k}`, ...walkKeys(v, `${path}${k}.`)]);
  return [];
};

describe("flag off: every portal booking route is a plain 404 with no reads or side effects", () => {
  for (const [name, value, appEnv] of [["unset", undefined, "test"], ["false", "false", "test"], ["true in production (fails closed)", "true", "production"]] as const) {
    it(`404 when ENABLE_PILOT_PORTAL is ${name}`, async () => {
      const previous = process.env.APP_ENV;
      if (value === undefined) delete process.env.ENABLE_PILOT_PORTAL;
      else process.env.ENABLE_PILOT_PORTAL = value;
      process.env.APP_ENV = appEnv;
      try {
        const before = await snapshot();
        for (const cookie of [owner.cookie, admin.cookie, undefined]) {
          const rs = [
            await get(cookie),
            await get(cookie, fx.bookingId),
            await callRoute(renewalRoute.POST, "POST", "/x", { cookie, body: { privacyAcknowledged: true }, headers: { "idempotency-key": "flag-off-key-1" } }, { id: fx.bookingId }),
          ];
          for (const r of rs) {
            expect(r.status).toBe(404);
            expect(r.headers.get("cache-control")).toBe("private, no-store");
          }
        }
        expect(await snapshot()).toEqual(before);
      } finally {
        process.env.APP_ENV = previous;
        process.env.ENABLE_PILOT_PORTAL = "true";
      }
    });
  }
});

describe("authorization matrix", () => {
  it("anonymous callers get 401", async () => {
    expect((await get(undefined)).status).toBe(401);
    expect((await get(undefined, fx.bookingId)).status).toBe(401);
    expect((await callRoute(renewalRoute.POST, "POST", "/x", { body: {}, headers: { "idempotency-key": "anon-key-0001" } }, { id: fx.bookingId })).status).toBe(401);
  });

  it("non-members, staff without a membership, revoked members and members of another organization all see the same 404 as a missing booking", async () => {
    const before = await snapshot();
    const missing = await json(await get(owner.cookie, randomUUID()));
    expect(missing.error?.code).toBe("NOT_FOUND");
    for (const who of [nonMember, admin, revoked, foreign]) {
      const r = await get(who.cookie, fx.bookingId);
      const body = await json(r);
      expect(r.status, "detail").toBe(404);
      expect(body.error).toEqual(missing.error);
      const w = await callRoute(renewalRoute.POST, "POST", "/x", { cookie: who.cookie, body: { privacyAcknowledged: true }, headers: { "idempotency-key": "matrix-key-0001" } }, { id: fx.bookingId });
      expect(w.status, "renewal").toBe(404);
      expect((await json(w)).error).toEqual(missing.error);
    }
    for (const who of [nonMember, admin, revoked]) expect((await get(who.cookie)).status, "list").toBe(404);
    // Only the rate limit counters (and nothing else) change.
    const after = await snapshot();
    expect({ ...after, rate_limit_window: 0 }).toEqual({ ...before, rate_limit_window: 0 });
  });

  it("an unverified email is denied", async () => {
    const u = await join(fx.orgId, "ADVERTISER_ADMIN");
    await unverify(database, u.id);
    expect((await get(u.cookie)).status).toBe(403);
    expect((await get(u.cookie, fx.bookingId)).status).toBe(403);
  });

  it("a malformed booking id is the same 404", async () => {
    const r = await get(owner.cookie, "not-a-uuid");
    expect(r.status).toBe(404);
  });

  it("service methods re-check the membership claim themselves", async () => {
    const db = getDb();
    await expect(listPortalBookings(db, asClaim(nonMember.id, fx.orgId))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listPortalBookings(db, asClaim(admin.id, fx.orgId))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(listPortalBookings(db, asClaim(revoked.id, fx.orgId))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPortalBooking(db, asClaim(foreign.id, fx.orgId), fx.bookingId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    // A member claiming the right user with another organization's id is not a member of it.
    await expect(getPortalBooking(db, asClaim(owner.id, other.orgId), other.bookingId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPortalBooking(db, asClaim(owner.id, fx.orgId), other.bookingId)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(getPortalBooking(db, asClaim(owner.id, "not-a-uuid"), fx.bookingId)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a viewer can read but cannot upload or renew", async () => {
    const list = await json(await get(viewer.cookie));
    expect(list.data.bookings.map((b: { id: string }) => b.id)).toEqual([fx.bookingId]);
    const detail = await json(await get(viewer.cookie, fx.bookingId));
    expect(detail.data.can).toEqual({ upload: false, renew: false });
    const r = await callRoute(renewalRoute.POST, "POST", "/x", { cookie: viewer.cookie, body: { privacyAcknowledged: true }, headers: { "idempotency-key": "viewer-key-0001" } }, { id: fx.bookingId });
    expect(r.status).toBe(403);
    expect(await count("lead")).toBe(0);
  });

  it("an admin member sees upload rights while uploads are possible", async () => {
    const detail = await json(await get(owner.cookie, fx.bookingId));
    expect(detail.data.can.upload).toBe(true);
    expect(detail.data.creative.uploadsOpen).toBe(true);
    process.env.CREATIVE_STORAGE_MODE = "off";
    try {
      expect((await json(await get(owner.cookie, fx.bookingId))).data.creative.uploadsOpen).toBe(false);
    } finally {
      process.env.CREATIVE_STORAGE_MODE = "test";
    }
  });
});

describe("DTOs never contain forbidden fields", () => {
  it("list and detail JSON, built from rows seeded with sentinel internal values, expose only allowlisted keys", async () => {
    const invoiceId = await invoiceFor(fx);
    await verify(fx, invoiceId, 400);
    await report(invoiceId, 300);
    await insertRow(database.pool, "booking_schedule", { booking_id: fx.bookingId, operating_window: "06:00-22:00", loop_description: SENTINEL, device_reference: SENTINEL, recorded_by: fx.staffId });
    await insertRow(database.pool, "incident", { placement_id: fx.placementId, cause: SENTINEL, response: SENTINEL, created_by: fx.staffId });
    const assetId = await insertFileAsset(database.pool, owner.id, { organization_id: fx.orgId, booking_id: fx.bookingId, storage_key: `${SENTINEL}-key`, status: "QUARANTINED", scan_status: "INFECTED", scan_engine: SENTINEL });
    await insertRow(database.pool, "creative_version", { booking_id: fx.bookingId, version_no: 1, file_asset_id: assetId, sha256: SHA, mime: "image/png", width_px: 10, height_px: 10, status: "QUARANTINED", uploaded_by: owner.id, regulatory_clearance_ref: SENTINEL });

    const list = await get(owner.cookie);
    const listJson = await json(list);
    const detail = await get(owner.cookie, fx.bookingId);
    const detailJson = await json(detail);
    for (const r of [list, detail]) expect(r.headers.get("cache-control")).toBe("private, no-store");
    for (const body of [listJson, detailJson]) {
      expect(JSON.stringify(body)).not.toContain(SENTINEL);
      // Accepted quote and booking line rows are immutable, so their private values are the fixture's own: contract proof, terms version, snapshots.
      for (const internal of ["SYNTHETIC-PROOF", "terms-test", fx.siteId, fx.staffId, fx.placementId, fx.quoteLineId]) expect(JSON.stringify(body)).not.toContain(internal);
      const keys = walkKeys(body.data);
      for (const bad of FORBIDDEN_PORTAL_KEYS) expect(keys.filter((k) => k === bad || k.endsWith(`.${bad}`)), bad).toEqual([]);
    }
    expect(Object.keys(detailJson.data).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    expect(Object.keys(listJson.data.bookings[0]).sort()).toEqual([...PORTAL_BOOKING_SUMMARY_KEYS].sort());
    expect(listJson.data.organizations).toEqual([{ id: fx.orgId, displayName: expect.any(String), role: "ADVERTISER_ADMIN" }]);
    // The infected scan result is never revealed: the version just reads as being checked, and has no download id.
    expect(detailJson.data.creative.versions).toMatchObject([{ versionNo: 1, status: "CHECKING", assetId: null, rejectionReason: null }]);
    expect(detailJson.data.schedule).toEqual({ operatingWindow: "06:00-22:00" });
  });
});

describe("payment status is derived from verified payments only", () => {
  it("ignores REPORTED, REJECTED and REVERSED payments and reflects refunds", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const status = async () => (await json(await get(m.cookie, b.bookingId))).data;
    expect((await status()).invoice).toBeNull();
    const invoiceId = await invoiceFor(b, 1000);
    expect((await status()).invoice).toMatchObject({ paymentStatus: "UNPAID", paymentLabel: "Payment pending", paidPesewas: "0", outstandingPesewas: "1000" });

    await report(invoiceId, 1000); // REPORTED: not money yet
    const rejected = await report(invoiceId, 1000);
    await q(`UPDATE payment_record SET state = 'REJECTED', decision_reason = 'SYNTHETIC' WHERE id = $1`, [rejected]);
    const reversedId = await verify(b, invoiceId, 1000);
    await q(`UPDATE payment_record SET state = 'REVERSED', decision_reason = 'SYNTHETIC', reversed_by = $2, reversed_at = now() WHERE id = $1`, [reversedId, b.staffId]);
    expect((await status()).invoice).toMatchObject({ paymentStatus: "UNPAID", paymentLabel: "Payment pending" });

    const first = await verify(b, invoiceId, 400);
    expect((await status()).invoice).toMatchObject({ paymentStatus: "PARTIAL", paymentLabel: "Partly paid", paidPesewas: "400", outstandingPesewas: "600" });
    const second = await verify(b, invoiceId, 600);
    expect((await status()).invoice).toMatchObject({ paymentStatus: "PAID", paymentLabel: "Paid", outstandingPesewas: "0" });
    expect((await status()).timeline.map((e: { key: string }) => e.key)).toContain("PAYMENT_VERIFIED");

    await insertRow(database.pool, "payment_adjustment", { invoice_id: invoiceId, payment_record_id: second, kind: "REFUND", amount_pesewas: 250, reason: "SYNTHETIC", recorded_by: b.staffId });
    const afterRefund = await status();
    expect(afterRefund.invoice).toMatchObject({ paymentStatus: "PARTIAL", paymentLabel: "Partly paid", paidPesewas: "750", outstandingPesewas: "250" });
    expect(afterRefund.timeline.map((e: { key: string }) => e.key)).not.toContain("PAYMENT_VERIFIED");
    await insertRow(database.pool, "payment_adjustment", { invoice_id: invoiceId, payment_record_id: second, kind: "CREDIT", amount_pesewas: 350, reason: "SYNTHETIC", recorded_by: b.staffId });
    await insertRow(database.pool, "payment_adjustment", { invoice_id: invoiceId, payment_record_id: first, kind: "REFUND", amount_pesewas: 400, reason: "SYNTHETIC", recorded_by: b.staffId });
    expect((await status()).invoice).toMatchObject({ paymentStatus: "REFUNDED", paymentLabel: "Refunded" });
  });

  it("a CONFIRMED booking reads Awaiting creative, then Payment pending once creative is approved, and Confirmed when paid", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const label = async () => (await json(await get(m.cookie, b.bookingId))).data.statusLabel;
    const invoiceId = await invoiceFor(b);
    expect(await label()).toBe("Awaiting creative");
    const assetId = await insertFileAsset(database.pool, m.id, { organization_id: b.orgId, booking_id: b.bookingId, status: "QUARANTINED" });
    await q(`UPDATE file_asset SET scan_status = 'CLEAN', scanned_at = now(), status = 'VERIFIED', verified_at = now(), sha256 = $2 WHERE id = $1`, [assetId, SHA]);
    const versionId = await insertRow(database.pool, "creative_version", { booking_id: b.bookingId, version_no: 1, file_asset_id: assetId, sha256: SHA, mime: "image/png", width_px: 10, height_px: 10, status: "IN_REVIEW", uploaded_by: m.id });
    expect(await label()).toBe("Awaiting creative");
    await q(`UPDATE creative_version SET status = 'APPROVED', decision_by = $2, decision_at = now(), rights_ack_at = now() WHERE id = $1`, [versionId, b.staffId]);
    expect(await label()).toBe("Payment pending");
    const detail = (await json(await get(m.cookie, b.bookingId))).data;
    expect(detail.timeline.map((e: { key: string }) => e.key)).toEqual(expect.arrayContaining(["BOOKING_CONFIRMED", "CREATIVE_APPROVED"]));
    expect(detail.creative.versions).toMatchObject([{ status: "APPROVED", assetId }]);
    await verify(b, invoiceId, 1000);
    expect(await label()).toBe("Confirmed");
    await setStatus(b, "SCHEDULED");
    expect(await label()).toBe("Scheduled");
    await setStatus(b, "LIVE");
    expect(await label()).toBe("Live");
  });
});

describe("blockers match the B5 gates and stay neutral", () => {
  it("lists the same conditions blockersFor reports, in advertiser wording, beside the status label", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const row = (await findBookingRow(getDb(), b.bookingId))!;
    const gates = (await blockersFor(getDb(), row, "SCHEDULED", new Date())).map((x) => x.code);
    expect(gates).toEqual(expect.arrayContaining(["INVOICE_MISSING", "CREATIVE_NOT_APPROVED", "SCHEDULE_NOT_RECORDED"]));
    const detail = (await json(await get(m.cookie, b.bookingId))).data;
    const codes = detail.blockers.map((x: { code: string }) => x.code);
    expect(codes).toEqual(expect.arrayContaining(["INVOICE_PENDING", "CREATIVE_NEEDED", "SCHEDULE_PENDING"]));
    expect(detail.statusLabel).toBe("Awaiting creative");
    for (const g of gates) {
      const expected = ({ INVOICE_MISSING: "INVOICE_PENDING", INVOICE_VOID: "INVOICE_PENDING", PAYMENT_NOT_PAID: "PAYMENT_PENDING", CREATIVE_NOT_APPROVED: "CREATIVE_NEEDED", PLACEMENT_NOT_ELIGIBLE: "PLACEMENT_UNAVAILABLE", OPEN_INCIDENT: "PAUSED", SCHEDULE_NOT_RECORDED: "SCHEDULE_PENDING" } as Record<string, string>)[g];
      if (expected) expect(codes).toContain(expected);
    }
    const invoiceId = await invoiceFor(b);
    expect((await json(await get(m.cookie, b.bookingId))).data.blockers.map((x: { message: string }) => x.message)).toContain("Waiting for payment verification");
    await verify(b, invoiceId, 1000);
    expect((await json(await get(m.cookie, b.bookingId))).data.blockers.map((x: { code: string }) => x.code)).not.toContain("PAYMENT_PENDING");
  });

  it("an open incident reads Under review before launch and Temporarily paused when live, never with its cause", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const incidentId = await insertRow(database.pool, "incident", { placement_id: b.placementId, cause: SENTINEL, created_by: b.staffId });
    let body = await json(await get(m.cookie, b.bookingId));
    expect(body.data.blockers).toContainEqual({ code: "PAUSED", message: "Under review" });
    await setStatus(b, "SCHEDULED", "LIVE");
    body = await json(await get(m.cookie, b.bookingId));
    expect(body.data.blockers).toEqual([{ code: "PAUSED", message: "Temporarily paused" }]);
    expect(JSON.stringify(body)).not.toContain(SENTINEL);
    await q(`UPDATE incident SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE id = $1`, [incidentId, b.staffId]);
    expect((await json(await get(m.cookie, b.bookingId))).data.blockers).toEqual([]);
  });
});

describe("creative versions are own-organization only", () => {
  it("lists versions newest first with the advertiser-facing reason on rejected ones", async () => {
    const b = await insertBookingFixture(database.pool);
    const o = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const mk = async (fixture: BookingFixture, userId: string, no: number, status: string, extra: Record<string, unknown> = {}) => {
      const assetId = await insertFileAsset(database.pool, userId, { organization_id: fixture.orgId, booking_id: fixture.bookingId });
      return insertRow(database.pool, "creative_version", { booking_id: fixture.bookingId, version_no: no, file_asset_id: assetId, sha256: SHA, mime: "image/png", width_px: 10, height_px: 10, status, uploaded_by: userId, ...extra });
    };
    const otherUser = await join(o.orgId, "ADVERTISER_ADMIN");
    const foreignVersion = await mk(o, otherUser.id, 1, "IN_REVIEW");
    const v1 = await mk(b, m.id, 1, "IN_REVIEW");
    await q(`UPDATE creative_version SET status = 'REJECTED', decision_by = $2, decision_at = now(), rejection_reason = 'Image is the wrong size' WHERE id = $1`, [v1, b.staffId]);
    const v2 = await mk(b, m.id, 2, "IN_REVIEW");
    const detail = (await json(await get(m.cookie, b.bookingId))).data;
    expect(detail.creative.versions.map((v: { versionNo: number; status: string }) => [v.versionNo, v.status])).toEqual([[2, "IN_REVIEW"], [1, "REJECTED"]]);
    expect(detail.creative.versions[1].rejectionReason).toBe("Image is the wrong size");
    const ids = detail.creative.versions.map((v: { id: string }) => v.id);
    expect(ids).toEqual([v2, v1]);
    expect(ids).not.toContain(foreignVersion);
    // The other organization's booking, with its version, is a 404 for this member.
    expect((await get(m.cookie, o.bookingId)).status).toBe(404);
  });
});

describe("timeline uses real timestamps only", () => {
  it("shows recorded milestones and nothing estimated", async () => {
    const b = await insertBookingFixture(database.pool);
    const m = await join(b.orgId, "ADVERTISER_ADMIN");
    const keys = async () => (await json(await get(m.cookie, b.bookingId))).data.timeline.map((e: { key: string }) => e.key);
    expect(await keys()).toEqual(["QUOTE_ACCEPTED", "BOOKING_CONFIRMED"]);
    await q(`INSERT INTO audit_event (actor_type, entity_type, entity_id, action, metadata) VALUES ('SYSTEM', 'booking', $1, 'BOOKING_SCHEDULED', '{}')`, [b.bookingId]);
    await setStatus(b, "SCHEDULED", "LIVE");
    const detail = (await json(await get(m.cookie, b.bookingId))).data;
    expect(detail.timeline.map((e: { key: string }) => e.key)).toEqual(["QUOTE_ACCEPTED", "BOOKING_CONFIRMED", "SCHEDULED", "LIVE"]);
    expect(JSON.stringify(detail)).not.toContain("SYNTHETIC evidence");
    for (const e of detail.timeline) expect(new Date(e.at).getTime()).not.toBeNaN();
    expect(detail.delivery).toEqual({ available: false, message: "Delivery reports will appear here once available.", reports: [] });
  });
});

describe("organization selection is made on the server from the caller's own memberships", () => {
  it("a member of several organizations gets a chooser and no data until one is selected", async () => {
    const r = await get(multi.cookie);
    const body = await json(r);
    expect(r.status).toBe(200);
    expect(body.data.selectionRequired).toBe(true);
    expect(body.data.selectedOrganizationId).toBeNull();
    expect(body.data.bookings).toEqual([]);
    expect(body.data.organizations.map((o: { id: string }) => o.id).sort()).toEqual([fx.orgId, other.orgId].sort());
    expect(JSON.stringify(body)).not.toContain(fx.bookingId);
  });

  it("?organization selects among own memberships only and scopes the list to it", async () => {
    const a = await json(await get(multi.cookie, undefined, `?organization=${fx.orgId}`));
    expect(a.data.selectionRequired).toBe(false);
    expect(a.data.selectedOrganizationId).toBe(fx.orgId);
    expect(a.data.bookings.every((x: { id: string }) => x.id === fx.bookingId)).toBe(true);
    const b = await json(await get(multi.cookie, undefined, `?organization=${other.orgId}`));
    expect(b.data.bookings.map((x: { id: string }) => x.id)).toEqual([other.bookingId]);
    // An organization the user does not belong to, a revoked one, a malformed id and a random id are all the same 404.
    const stranger = await insertOrganization(database.pool);
    for (const org of [third.orgId, stranger, "nope", randomUUID()]) {
      const r = await get(multi.cookie, undefined, `?organization=${org}`);
      expect(r.status, org).toBe(404);
      expect((await json(r)).error?.code).toBe("NOT_FOUND");
    }
    // A single-membership user cannot select another organization either.
    expect((await get(owner.cookie, undefined, `?organization=${other.orgId}`)).status).toBe(404);
  });

  it("a booking of a third organization is a 404 for a multi-org member, and the viewer role of the second org limits writes there", async () => {
    expect((await get(multi.cookie, third.bookingId)).status).toBe(404);
    const detail = await json(await get(multi.cookie, other.bookingId));
    expect(detail.data.can).toEqual({ upload: false, renew: false });
    const own = await json(await get(multi.cookie, fx.bookingId));
    expect(own.data.can.upload).toBe(true);
  });

  it("a user with a single active membership needs no choice", async () => {
    const body = await json(await get(foreign.cookie));
    expect(body.data.selectionRequired).toBe(false);
    expect(body.data.bookings.map((x: { id: string }) => x.id)).toEqual([other.bookingId]);
  });
});

describe("rate limiting", () => {
  it("limits renewal requests per member (5 per 15 minutes) before the service runs", async () => {
    const m = await join(fx.orgId, "ADVERTISER_ADMIN");
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await callRoute(renewalRoute.POST, "POST", "/x", { cookie: m.cookie, body: {}, headers: { "idempotency-key": "short" } }, { id: fx.bookingId })).status);
    }
    expect(statuses.slice(0, 5)).toEqual([422, 422, 422, 422, 422]);
    expect(statuses[5]).toBe(429);
  });
});

describe("origin", () => {
  it("renewal needs a trusted origin", async () => {
    const r = await callRoute(renewalRoute.POST, "POST", "/x", { cookie: owner.cookie, origin: "https://evil.example", body: {}, headers: { "idempotency-key": "origin-key-0001" } }, { id: fx.bookingId });
    expect(r.status).toBe(403);
    expect(ORIGIN).toBe("http://localhost:3000");
    requestHeaders.current = new Headers();
  });
});
