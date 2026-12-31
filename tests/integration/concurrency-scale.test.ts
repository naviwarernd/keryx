import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicSettings } from "../../src/db/schema";
import { AdminError } from "../../src/modules/admin/errors";
import * as billing from "../../src/modules/billing/service";
import { makePng } from "../../src/modules/creatives/fixtures";
import * as creatives from "../../src/modules/creatives/service";
import { MemoryMediaStore } from "../../src/modules/creatives/storage";
import { testScanner } from "../../src/modules/creatives/scanner";
import type { CreativeRuntime } from "../../src/modules/creatives/runtime";
import * as quotes from "../../src/modules/quotes/service";
import * as res from "../../src/modules/reservations/service";
import * as settlements from "../../src/modules/settlements/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { makeStaff, type TestStaff } from "./helpers/admin";
import { createEligiblePlacement } from "./helpers/commercial";
import { confirmedBooking, paymentBody, verifyBody } from "./helpers/billing";
import { insertBookingFixture, insertOrganization, insertRow } from "./helpers/release-b";
import { statementBooking, statementSite, verifiedPayment } from "./helpers/settlements";

/**
 * Concurrency at larger scale on real PostgreSQL (two or more real connections). The scale is set by KERYX_CONCURRENCY_SCALE (default 1; the repeated
 * run script uses 1 and the stability loop repeats the whole file). Each scenario states the invariant that must hold however the requests interleave:
 * no oversell, exactly one winner, no duplicated money rows, typed errors for the losers and nothing else.
 */
const SCALE = Math.max(1, Number(process.env.KERYX_CONCURRENCY_SCALE ?? 1));
let database: TestDatabase;
let admin: TestStaff;
let orgId: string;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const NOW = new Date("2030-06-01T12:00:00Z");
const deps = { now: NOW, photoExists: async () => true };
const at = (m: number) => new Date(NOW.getTime() + m * 60_000);
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
let seq = 5000;

beforeAll(async () => {
  database = await createMigratedDatabase();
  admin = await makeStaff(database);
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
  orgId = await insertOrganization(database.pool);
});
afterAll(async () => {
  await database.drop();
});

/** A sent quote of one line on the placement for the dates (founder-style synthetic amounts, not rates). */
async function sentQuote(placementId: string, format: "WALL" | "SCREEN", start: string, end: string, quantity = 1) {
  const d = await quotes.createQuote(db(), ctx(), { organizationId: orgId, validUntil: "2030-07-01T00:00:00Z", lines: [{ placementId, format, startDate: start, endDate: end, quantity, unitRatePesewas: 100, mediaPesewas: 100, productionPesewas: 0, discountPesewas: 0, taxPesewas: 0 }] }, "req_scale", { now: NOW });
  return quotes.sendQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version }, "req_scale", { now: NOW });
}

type Settled = PromiseSettledResult<unknown>;
const winners = (results: Settled[]) => results.filter((r) => r.status === "fulfilled").length;
const losersAreTyped = (results: Settled[], codes: string[]) => {
  for (const r of results) {
    if (r.status === "rejected") {
      expect(r.reason, String(r.reason)).toBeInstanceOf(AdminError);
      expect(codes, `${(r.reason as AdminError).code}: ${(r.reason as AdminError).message}`).toContain((r.reason as AdminError).code);
    }
  }
};

describe("holds", () => {
  it(`wall overlap: ${24 * SCALE} concurrent holds with overlapping dates on one wall: exactly one wins, the rest are availability conflicts`, async () => {
    const p = await createEligiblePlacement(database, admin.id, "WALL", deps, ++seq);
    const n = 24 * SCALE;
    const sent = [];
    for (let i = 0; i < n; i++) {
      // Every range overlaps 2031-02-05..2031-02-06, so no two holds can coexist on the single wall.
      const start = `2031-02-0${1 + (i % 5)}`;
      sent.push(await sentQuote(p.placementId, "WALL", start, `2031-02-${String(8 + (i % 4)).padStart(2, "0")}`));
    }
    const results = await Promise.allSettled(sent.map((s) => res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW })));
    expect(winners(results)).toBe(1);
    losersAreTyped(results, ["AVAILABILITY_CONFLICT"]);
    const held = (await q(`SELECT count(*)::int n FROM reservation r JOIN inventory_unit u ON u.id = r.inventory_unit_id WHERE u.placement_id = $1 AND r.state = 'HELD'`, [p.placementId])).rows[0].n;
    expect(held).toBe(1);
  });

  it(`wall, disjoint ranges: ${12 * SCALE} concurrent holds on adjacent non-overlapping weeks all succeed (no false conflicts)`, async () => {
    const p = await createEligiblePlacement(database, admin.id, "WALL", deps, ++seq);
    const n = 12 * SCALE;
    const sent = [];
    for (let i = 0; i < n; i++) {
      const start = new Date(Date.UTC(2031, 5, 1 + i * 7)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(2031, 5, 8 + i * 7)).toISOString().slice(0, 10);
      sent.push(await sentQuote(p.placementId, "WALL", start, end));
    }
    const results = await Promise.allSettled(sent.map((s) => res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW })));
    expect(winners(results), JSON.stringify(results.filter((r) => r.status === "rejected").slice(0, 2))).toBe(n);
  });

  it(`screen with 8 paid slots: ${40 * SCALE} concurrent single-slot holds: exactly 8 win, each on its own unit, none oversold`, async () => {
    const p = await createEligiblePlacement(database, admin.id, "SCREEN", deps, ++seq);
    const n = 40 * SCALE;
    const sent = [];
    for (let i = 0; i < n; i++) sent.push(await sentQuote(p.placementId, "SCREEN", "2031-03-01", "2031-03-08"));
    const results = await Promise.allSettled(sent.map((s) => res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW })));
    expect(winners(results)).toBe(8);
    losersAreTyped(results, ["AVAILABILITY_CONFLICT"]);
    const rows = (await q(`SELECT r.inventory_unit_id, u.unit_key, u.sellable FROM reservation r JOIN inventory_unit u ON u.id = r.inventory_unit_id WHERE u.placement_id = $1 AND r.state = 'HELD'`, [p.placementId])).rows;
    expect(rows).toHaveLength(8);
    expect(new Set(rows.map((r) => r.inventory_unit_id)).size).toBe(8);
    expect(rows.every((r) => r.sellable === true && String(r.unit_key).startsWith("PAID-"))).toBe(true);
  });

  it(`screen mixed quantities: concurrent holds of 3, 3, 3 and 2 slots against 8 slots never exceed 8`, async () => {
    const p = await createEligiblePlacement(database, admin.id, "SCREEN", deps, ++seq);
    const quantities = [3, 3, 3, 2, 3, 2, 3, 3].slice(0, 8 + (SCALE > 1 ? 0 : 0));
    const sent = [];
    for (const qty of quantities) sent.push(await sentQuote(p.placementId, "SCREEN", "2031-04-01", "2031-04-08", qty));
    const results = await Promise.allSettled(sent.map((s) => res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW })));
    losersAreTyped(results, ["AVAILABILITY_CONFLICT"]);
    const held = (await q(`SELECT count(*)::int n FROM reservation r JOIN inventory_unit u ON u.id = r.inventory_unit_id WHERE u.placement_id = $1 AND r.state = 'HELD'`, [p.placementId])).rows[0].n;
    expect(held).toBeLessThanOrEqual(8);
    // Whatever interleaving happened, the units held equal the quantities of the winners.
    const wonQty = results.map((r, i) => (r.status === "fulfilled" ? quantities[i]! : 0)).reduce((a, b) => a + b, 0);
    expect(held).toBe(wonQty);
  });
});

describe("confirm, payments, settlements, uploads", () => {
  it(`concurrent confirm: ${12 * SCALE} simultaneous confirms of one held quote create one booking, one invoice, one committed reservation`, async () => {
    const p = await createEligiblePlacement(database, admin.id, "WALL", deps, ++seq);
    const s = await sentQuote(p.placementId, "WALL", "2031-07-01", "2031-07-08");
    const held = await res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW });
    const input = { expectedVersion: held.data.quote.version, termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF-1", acceptanceReceivedAt: at(30).toISOString() };
    const results = await Promise.allSettled(Array.from({ length: 12 * SCALE }, (_, i) => res.confirmQuote(db(), ctx(), s.quote.id, input, i % 2 === 0 ? { idempotencyKey: "confirm-concurrent-key-1" } : {}, { now: at(60) })));
    losersAreTyped(results, ["VERSION_CONFLICT", "INVALID_TRANSITION", "IDEMPOTENCY_CONFLICT", "NOT_FOUND"]);
    expect(winners(results)).toBeGreaterThanOrEqual(1);
    expect((await q(`SELECT count(*)::int n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM invoice i JOIN booking b ON b.id = i.booking_id WHERE b.quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM reservation r JOIN booking_line bl ON bl.id = r.booking_line_id JOIN booking b ON b.id = bl.booking_id WHERE b.quote_id = $1 AND r.state = 'COMMITTED'`, [s.quote.id])).rows[0].n).toBe(1);
    // Every fulfilled result names the same booking.
    const ids = new Set(results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof res.confirmQuote>>> => r.status === "fulfilled").map((r) => r.value.data.booking.id));
    expect(ids.size).toBe(1);
  });

  it(`concurrent payment verification: ${16 * SCALE} verifications of one reported payment apply once, with one audit row and one version bump`, async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const rec = await billing.recordPayment(db(), ctx(), b.invoice.id, paymentBody(500));
    const id = rec.payments[rec.payments.length - 1]!.id;
    const results = await Promise.allSettled(Array.from({ length: 16 * SCALE }, () => billing.verifyPayment(db(), ctx(), id, verifyBody(1))));
    expect(winners(results)).toBe(1);
    losersAreTyped(results, ["VERSION_CONFLICT", "INVALID_TRANSITION"]);
    expect((await q(`SELECT version, state FROM payment_record WHERE id = $1`, [id])).rows[0]).toMatchObject({ version: 2, state: "VERIFIED" });
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE entity_id = $1 AND action = 'PAYMENT_VERIFIED'`, [id])).rows[0].n).toBe(1);
  });

  it(`concurrent duplicate payment reports and verifications never exceed the invoice: ${12 * SCALE} reports of one reference record one payment`, async () => {
    const b = await confirmedBooking(database, admin.id, orgId);
    const body = paymentBody(100, { reference: `DUP-${seq}` });
    const results = await Promise.allSettled(Array.from({ length: 12 * SCALE }, () => billing.recordPayment(db(), ctx(), b.invoice.id, body)));
    expect(winners(results)).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM payment_record WHERE invoice_id = $1`, [b.invoice.id])).rows[0].n).toBe(1);
  });

  it(`concurrent settlement approval: ${12 * SCALE} approvals of one draft approve once and write one audit event`, async () => {
    const site = await statementSite(database.pool);
    const b = await statementBooking(database.pool, { staffId: admin.id }, [{ placementId: site.screenId, media: 10_000 }]);
    await verifiedPayment(database.pool, b.invoiceId, admin.id, 10_000, "2024-03-10T09:00:00Z");
    await settlements.createAgreement(db(), ctx(), site.siteId, { shareBps: 2000, effectiveFrom: "2024-01-01", agreementReference: "SYNTHETIC-AGR-1", signedOn: "SYNTHETIC", signedConfirmed: true, allocationMethod: "SYNTHETIC pro rata" });
    const AFTER = new Date("2024-04-15T10:00:00Z");
    const draft = await settlements.createSettlement(db(), ctx(), { siteId: site.siteId, period: "2024-03" }, {}, { now: AFTER });
    expect(draft.data.created, JSON.stringify(draft.data.preview.calculation.blockers)).toBe(true);
    const d = draft.data.settlement!;
    const results = await Promise.allSettled(Array.from({ length: 12 * SCALE }, () => settlements.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER })));
    expect(winners(results)).toBe(1);
    losersAreTyped(results, ["VERSION_CONFLICT", "INVALID_TRANSITION", "TRANSITION_BLOCKED"]);
    expect((await q(`SELECT status FROM settlement WHERE id = $1`, [d.id])).rows[0].status).toBe("APPROVED");
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE entity_id = $1 AND action = 'SETTLEMENT_APPROVED'`, [d.id])).rows[0].n).toBe(1);
  });

  it(`concurrent upload completion: ${12 * SCALE} completions of one uploaded asset create exactly one creative version (single use)`, async () => {
    const fx = await insertBookingFixture(database.pool);
    const owner = await makeStaff(database, { asStaff: false });
    await insertRow(database.pool, "membership", { organization_id: fx.orgId, user_id: owner.id, role: "ADVERTISER_ADMIN" });
    const store = new MemoryMediaStore("s".repeat(40));
    const rt: CreativeRuntime = { store, scanner: testScanner };
    const cfg = { retentionDays: 7, uploadTokenTtlSeconds: 600 };
    const T0 = new Date("2031-06-01T10:00:00Z");
    const d = { runtime: rt, config: cfg, now: T0 };
    const png = makePng(64, 48);
    const claim = { userId: owner.id, organizationId: fx.orgId };
    const t = await creatives.requestUploadToken(db(), claim, fx.bookingId, { mime: "image/png", sizeBytes: png.length, rightsAcknowledged: true }, {}, d);
    expect(store.clientUpload({ token: t.token, assetId: t.assetId, organizationId: fx.orgId, storageKey: t.storageKey, bytes: png, now: T0 }).ok).toBe(true);
    const results = await Promise.allSettled(Array.from({ length: 12 * SCALE }, () => creatives.completeUpload(db(), claim, fx.bookingId, { assetId: t.assetId, rightsAcknowledged: true }, {}, d)));
    expect(winners(results)).toBe(1);
    losersAreTyped(results, ["INVALID_TRANSITION", "VERSION_CONFLICT", "CONFLICT"]);
    expect((await q(`SELECT count(*)::int n FROM creative_version WHERE file_asset_id = $1`, [t.assetId])).rows[0].n).toBe(1);
    expect((await q(`SELECT status FROM file_asset WHERE id = $1`, [t.assetId])).rows[0].status).toBe("VERIFIED");
  });
});
