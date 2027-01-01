import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv, makeStaff } from "./helpers/admin";
import { insertApprovedVersion, insertBookingFixture, insertRow, insertFileAsset, makeBookingLive, SHA, type BookingFixture } from "./helpers/release-b";
import { PORTAL_REVIEWED_COLUMNS } from "../helpers/portal-column-review";
import { AdminError } from "../../src/modules/admin/errors";
import { getDb } from "../../src/db/client";
import { getPortalBooking, listPortalBookings, listPortalOrganizations, requestRenewal } from "../../src/modules/portal/service";
import { downloadPublishedReport, listPublishedReports } from "../../src/modules/delivery/report";
import { completeUpload, readOwnAsset, requestUploadToken } from "../../src/modules/creatives/service";
import { FORBIDDEN_PORTAL_KEYS, PORTAL_BOOKING_DETAIL_KEYS, PORTAL_BOOKING_SUMMARY_KEYS } from "../../src/modules/portal/types";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

/**
 * Tenant isolation sweep: every portal read model (and every portal write service) runs against two organizations, each with a full
 * booking and a sentinel in EVERY internal free-text column of every source table (from tests/helpers/portal-column-review.ts).
 * A member of A must get only A data, no sentinel at all, and the identical not-found for B's ids as for random ids.
 */
type Org = { fx: BookingFixture; userId: string; viewerId: string; assetId: string; versionId: string; reportId: string; tag: string };
let database: TestDatabase;
let A: Org;
let B: Org;
const populated: string[] = [];
const claimOf = (o: Org) => ({ userId: o.userId, organizationId: o.fx.orgId });

async function buildOrg(tag: string): Promise<Org> {
  const pool = database.pool;
  const fx = await insertBookingFixture(pool, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }), capacity: 2 });
  await makeBookingLive(pool, fx);
  const u = await makeStaff(database, { asStaff: false });
  const v = await makeStaff(database, { asStaff: false });
  await insertRow(pool, "membership", { organization_id: fx.orgId, user_id: u.id, role: "ADVERTISER_ADMIN" });
  await insertRow(pool, "membership", { organization_id: fx.orgId, user_id: v.id, role: "ADVERTISER_VIEWER" });
  const invoiceId = await insertRow(pool, "invoice", { booking_id: fx.bookingId, reference: `INV-${tag}`, terms_snapshot: "{}", tax_snapshot: "{}", subtotal_pesewas: 1000, tax_pesewas: 0, total_pesewas: 1000, issued_by: fx.staffId });
  const payment = await insertRow(pool, "payment_record", { invoice_id: invoiceId, method: "BANK", provider: "p", reference: `SYNTHETIC-REF-${tag}`, normalized_reference: `SYNTHETIC-REF-${tag}`, amount_pesewas: 400, reported_at: new Date().toISOString() });
  await pool.query(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now(), clearance_ref = 'c', version = version + 1 WHERE id = $1`, [payment, fx.staffId]);
  await insertRow(pool, "payment_adjustment", { invoice_id: invoiceId, payment_record_id: payment, kind: "REFUND", amount_pesewas: 10, reason: "r", recorded_by: fx.staffId });
  const assetId = await insertFileAsset(pool, fx.staffId, { organization_id: fx.orgId, booking_id: fx.bookingId, status: "VERIFIED", sha256: SHA, verified_at: new Date().toISOString(), scan_status: "CLEAN", scanned_at: new Date().toISOString() });
  const versionId = await insertRow(pool, "creative_version", { booking_id: fx.bookingId, version_no: 1, file_asset_id: assetId, sha256: SHA, mime: "image/png", width_px: 10, height_px: 10, status: "APPROVED", uploaded_by: fx.staffId, decision_by: fx.staffId, decision_at: new Date().toISOString(), rights_ack_at: new Date().toISOString() });
  const reportId = await insertRow(pool, "report", {
    booking_id: fx.bookingId,
    period_start: "2031-01-01",
    period_end: "2031-01-08",
    source_coverage: JSON.stringify({ batches: [] }),
    metrics_snapshot: JSON.stringify({ schemaVersion: 1, kind: "WALL", inputs: { loopSeconds: null, operatingWindows: [], vendorAggregate: null }, screen: null, wall: null, notes: [] }),
  });
  await pool.query(`UPDATE report SET status = 'PUBLISHED', approved_by = $2, approved_at = now(), published_by = $2, published_at = now() WHERE id = $1`, [reportId, fx.staffId]);
  return { fx, userId: u.id, viewerId: v.id, assetId, versionId, reportId, tag };
}

/** Writes a sentinel into every internal free-text column of the source tables, bypassing triggers (immutability) with replica mode. */
async function plantSentinels(): Promise<void> {
  const client = await database.pool.connect();
  try {
    await client.query(`SET session_replication_role = replica`);
    await client.query("BEGIN");
    for (const [table, columns] of Object.entries(PORTAL_REVIEWED_COLUMNS)) {
      for (const [column, kind] of Object.entries(columns)) {
        if (kind !== "internal-text") continue;
        const types = await client.query<{ data_type: string }>(`SELECT data_type FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, [table, column]);
        const jsonb = types.rows[0]!.data_type === "jsonb";
        const value = `SENTINEL-INT-${table}.${column}`.toUpperCase();
        // Unique per row (some columns are unique) and uppercase (normalized references are checked to be uppercase).
        const text = `($1::text || '-' || upper(substr(md5(ctid::text), 1, 6)))`;
        const expr = jsonb ? `to_jsonb(${text})` : text;
        // Prefer every row; where a constraint forbids it (for example a reason on a row that is not rejected), fall back to the rows that already hold a value.
        await client.query("SAVEPOINT s");
        try {
          const r = await client.query(`UPDATE "${table}" SET "${column}" = ${expr} WHERE true`, [value]);
          await client.query("RELEASE SAVEPOINT s");
          if (r.rowCount) populated.push(`${table}.${column}`);
        } catch {
          await client.query("ROLLBACK TO SAVEPOINT s");
          try {
            const r = await client.query(`UPDATE "${table}" SET "${column}" = ${expr} WHERE "${column}" IS NOT NULL`, [value]);
            if (r.rowCount) populated.push(`${table}.${column}`);
          } catch {
            await client.query("ROLLBACK TO SAVEPOINT s");
          }
        }
      }
    }
    await client.query("COMMIT");
  } finally {
    await client.query(`SET session_replication_role = DEFAULT`).catch(() => undefined);
    client.release();
  }
}

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true", CREATIVE_STORAGE_MODE: "test" });
  A = await buildOrg("AAAA");
  B = await buildOrg("BBBB");
  await database.pool.query(`UPDATE organization SET display_name = $2 WHERE id = $1`, [A.fx.orgId, "SENTINEL-ORG-NAME-A"]);
  await database.pool.query(`UPDATE organization SET display_name = $2 WHERE id = $1`, [B.fx.orgId, "SENTINEL-ORG-NAME-B"]);
  await plantSentinels();
});
afterAll(async () => {
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

const db = () => getDb();
async function notFoundOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AdminError);
    const e = error as AdminError;
    return JSON.stringify({ code: e.code, status: e.status, message: e.message });
  }
  throw new Error("expected a not-found error but the call succeeded");
}
const everyKey = (value: unknown, found = new Set<string>()): Set<string> => {
  if (Array.isArray(value)) value.forEach((v) => everyKey(v, found));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      found.add(k);
      everyKey(v, found);
    }
  }
  return found;
};

describe("sentinels are planted (so the sweep can fail)", () => {
  it("fills most internal free-text columns, and the sentinel is really in the database", async () => {
    expect(populated.length).toBeGreaterThanOrEqual(22);
    const hit = (await database.pool.query(`SELECT count(*)::int n FROM invoice WHERE terms_snapshot::text LIKE '%SENTINEL-INT-INVOICE.TERMS_SNAPSHOT%'`)).rows[0].n;
    expect(hit).toBeGreaterThan(0);
    expect((await database.pool.query(`SELECT count(*)::int n FROM site WHERE private_contact LIKE 'SENTINEL-INT-SITE.PRIVATE_CONTACT-%'`)).rows[0].n).toBeGreaterThan(0);
  });
});

describe("every portal read model, member of A", () => {
  it("lists only A: organizations, bookings, reports. No sentinel, no B identifier, DTO keys equal the allowlists", async () => {
    const orgs = await listPortalOrganizations(db(), A.userId);
    expect(orgs.map((o) => o.id)).toEqual([A.fx.orgId]);
    const list = await listPortalBookings(db(), claimOf(A));
    expect(list.map((b) => b.id)).toEqual([A.fx.bookingId]);
    const detail = await getPortalBooking(db(), claimOf(A), A.fx.bookingId);
    const reports = await listPublishedReports(db(), claimOf(A), A.fx.bookingId);
    const csv = await downloadPublishedReport(db(), claimOf(A), A.fx.bookingId, A.reportId, "csv");
    const html = await downloadPublishedReport(db(), claimOf(A), A.fx.bookingId, A.reportId, "html");
    expect(Object.keys(list[0]!).sort()).toEqual([...PORTAL_BOOKING_SUMMARY_KEYS].sort());
    expect(Object.keys(detail).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    expect(reports.reports).toHaveLength(1);
    const everything = JSON.stringify({ orgs, list, detail, reports, csv: csv.body, html: html.body });
    expect(everything).not.toContain("SENTINEL-INT-");
    expect(everything).not.toContain("SENTINEL-ORG-NAME-B");
    for (const id of [B.fx.bookingId, B.fx.orgId, B.assetId, B.versionId, B.reportId, B.fx.quoteId, B.fx.placementId, B.fx.siteId, B.userId]) expect(everything).not.toContain(id);
    expect(everything).not.toContain("SYNTHETIC-REF-BBBB");
    const keys = everyKey({ list, detail, reports });
    for (const forbidden of FORBIDDEN_PORTAL_KEYS) expect(keys.has(forbidden), `forbidden key ${forbidden}`).toBe(false);
  });

  it("the viewer of A sees what the admin of A sees, except for the write capabilities", async () => {
    const viewerClaim = { userId: A.viewerId, organizationId: A.fx.orgId };
    const viewer = await getPortalBooking(db(), viewerClaim, A.fx.bookingId);
    const admin = await getPortalBooking(db(), claimOf(A), A.fx.bookingId);
    expect(viewer.can).toEqual({ upload: false, renew: false });
    expect(admin.can).toEqual({ upload: true, renew: true });
    expect({ ...viewer, can: null }).toEqual({ ...admin, can: null });
  });

  it("B's booking, report and asset ids are the same not-found as random ids, in every read model", async () => {
    const claim = claimOf(A);
    const random = randomUUID();
    const sameAsRandom = async (foreign: () => Promise<unknown>, missing: () => Promise<unknown>) => expect(await notFoundOf(foreign())).toBe(await notFoundOf(missing()));
    await sameAsRandom(() => getPortalBooking(db(), claim, B.fx.bookingId), () => getPortalBooking(db(), claim, random));
    await sameAsRandom(() => listPublishedReports(db(), claim, B.fx.bookingId), () => listPublishedReports(db(), claim, random));
    await sameAsRandom(() => downloadPublishedReport(db(), claim, B.fx.bookingId, B.reportId, "csv"), () => downloadPublishedReport(db(), claim, random, random, "csv"));
    await sameAsRandom(() => downloadPublishedReport(db(), claim, A.fx.bookingId, B.reportId, "csv"), () => downloadPublishedReport(db(), claim, A.fx.bookingId, random, "csv"));
    await sameAsRandom(() => readOwnAsset(db(), claim, B.assetId), () => readOwnAsset(db(), claim, random));
    await sameAsRandom(() => requestUploadToken(db(), claim, B.fx.bookingId, { mime: "image/png", sizeBytes: 10, rightsAcknowledged: true }), () => requestUploadToken(db(), claim, random, { mime: "image/png", sizeBytes: 10, rightsAcknowledged: true }));
    await sameAsRandom(() => completeUpload(db(), claim, B.fx.bookingId, { assetId: B.assetId, rightsAcknowledged: true }), () => completeUpload(db(), claim, random, { assetId: random, rightsAcknowledged: true }));
    await sameAsRandom(() => completeUpload(db(), claim, A.fx.bookingId, { assetId: B.assetId, rightsAcknowledged: true }), () => completeUpload(db(), claim, A.fx.bookingId, { assetId: random, rightsAcknowledged: true }));
    await sameAsRandom(() => requestRenewal(db(), claim, B.fx.bookingId, { privacyAcknowledged: true }, { idempotencyKey: null }), () => requestRenewal(db(), claim, random, { privacyAcknowledged: true }, { idempotencyKey: null }));
  });

  it("a forged claim (A's user, B's organization) and a mismatched asset or booking pairing are refused: the claim is verified against memberships", async () => {
    const forged = { userId: A.userId, organizationId: B.fx.orgId };
    await notFoundOf(listPortalBookings(db(), forged));
    await notFoundOf(getPortalBooking(db(), forged, B.fx.bookingId));
    await notFoundOf(listPublishedReports(db(), forged, B.fx.bookingId));
    await notFoundOf(readOwnAsset(db(), forged, B.assetId));
    // A staff user without a membership learns nothing either.
    const staff = await makeStaff(database);
    await notFoundOf(getPortalBooking(db(), { userId: staff.id, organizationId: A.fx.orgId }, A.fx.bookingId));
  });

  it("refused portal writes change no row", async () => {
    const tables = ["booking", "file_asset", "creative_version", "lead", "outbox", "audit_event", "idempotency", "report", "invoice", "payment_record"];
    const count = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await database.pool.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n])));
    const before = await count();
    await notFoundOf(requestUploadToken(db(), claimOf(A), B.fx.bookingId, { mime: "image/png", sizeBytes: 10, rightsAcknowledged: true }));
    await notFoundOf(requestRenewal(db(), claimOf(A), B.fx.bookingId, { privacyAcknowledged: true }, { idempotencyKey: null }));
    expect(await count()).toEqual(before);
  });
});

describe("the portal list never crosses organizations even when one user belongs to both", () => {
  it("a user in A and B sees each organization only when that organization is selected", async () => {
    await insertRow(database.pool, "membership", { organization_id: B.fx.orgId, user_id: A.userId, role: "ADVERTISER_VIEWER" });
    const orgs = await listPortalOrganizations(db(), A.userId);
    expect(orgs.map((o) => o.id).sort()).toEqual([A.fx.orgId, B.fx.orgId].sort());
    const asA = JSON.stringify(await listPortalBookings(db(), { userId: A.userId, organizationId: A.fx.orgId }));
    const asB = JSON.stringify(await listPortalBookings(db(), { userId: A.userId, organizationId: B.fx.orgId }));
    expect(asA).toContain(A.fx.bookingId);
    expect(asA).not.toContain(B.fx.bookingId);
    expect(asB).toContain(B.fx.bookingId);
    expect(asB).not.toContain(A.fx.bookingId);
    // As a viewer of B, the user still cannot write there.
    await expect(requestUploadToken(db(), { userId: A.userId, organizationId: B.fx.orgId }, B.fx.bookingId, { mime: "image/png", sizeBytes: 10, rightsAcknowledged: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
    void insertApprovedVersion;
  });
});
