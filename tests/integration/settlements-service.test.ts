import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { expectPgError, insertStaff, PG } from "./helpers/fixtures";
import { insertOrganization, insertRow } from "./helpers/release-b";
import { refund, reportedPayment, statementBooking, statementSite, verifiedPayment } from "./helpers/settlements";
import * as svc from "../../src/modules/settlements/service";
import { renderStatementCsv, renderStatementHtml } from "../../src/modules/settlements/render";

/** B10 service on real PostgreSQL (ADR 0013). Synthetic arithmetic values only. March 2024 is the statement month; "now" is injected where it matters. */
let database: TestDatabase;
let staffId: string;
let orgId: string;
const db = () => database.db as never;
const ctx = () => ({ userId: staffId });
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const AFTER = new Date("2024-04-15T10:00:00Z");
const MARCH = "2024-03";
const agreementBody = (extra: Record<string, unknown> = {}) => ({ shareBps: 2000, effectiveFrom: "2024-01-01", agreementReference: "SYNTHETIC-AGR-1", signedOn: "SYNTHETIC date", signedConfirmed: true, allocationMethod: "SYNTHETIC pro rata by quote line amount", ...extra });
const create = (siteId: string, period = MARCH) => svc.createSettlement(db(), ctx(), { siteId, period }, {}, { now: AFTER });

/** A site with a signed agreement and one booking: SCREEN 10000 media on the site, verified 10000 on 2024-03-10. Share at 2000 bps is 2000. */
async function basic(opts: { agreement?: Record<string, unknown> | null; pay?: number } = {}) {
  const s = await statementSite(database.pool);
  if (opts.agreement !== null) await svc.createAgreement(db(), ctx(), s.siteId, agreementBody(opts.agreement));
  const b = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: s.screenId, media: 10_000 }]);
  const paymentId = await verifiedPayment(database.pool, b.invoiceId, staffId, opts.pay ?? 10_000, "2024-03-10T09:00:00Z");
  return { ...s, ...b, paymentId };
}

beforeAll(async () => {
  database = await createMigratedDatabase();
  staffId = await insertStaff(database.pool);
  orgId = await insertOrganization(database.pool);
});
afterAll(async () => {
  await database.drop();
});

describe("host agreements", () => {
  it("records append-only versions with an explicit signed confirmation and no default share", async () => {
    const s = await statementSite(database.pool);
    await expect(svc.createAgreement(db(), ctx(), s.siteId, { ...agreementBody(), shareBps: undefined })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(svc.createAgreement(db(), ctx(), s.siteId, agreementBody({ shareBps: 10_001 }))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(svc.createAgreement(db(), ctx(), s.siteId, agreementBody({ signedConfirmed: undefined }))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(svc.createAgreement(db(), ctx(), s.siteId, agreementBody({ effectiveTo: "2023-01-01" }))).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(svc.createAgreement(db(), ctx(), randomUUID(), agreementBody())).rejects.toMatchObject({ code: "NOT_FOUND" });
    const a1 = await svc.createAgreement(db(), ctx(), s.siteId, agreementBody({ shareBps: 0 }));
    const a2 = await svc.createAgreement(db(), ctx(), s.siteId, agreementBody({ shareBps: 10_000, signedConfirmed: false }));
    expect([a1.version, a2.version]).toEqual([1, 2]);
    expect((await svc.listAgreements(db(), ctx(), s.siteId)).map((a) => a.version)).toEqual([2, 1]);
    await expectPgError(q(`UPDATE host_agreement SET share_bps = 1 WHERE id = $1`, [a1.id]), PG.integrity);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE entity_type = 'host_agreement' AND entity_id = $1`, [a2.id])).rows[0];
    expect(JSON.stringify(audit.metadata)).not.toContain("SYNTHETIC");
    expect(audit.metadata).toMatchObject({ shareBps: 10_000, signedConfirmed: false, version: 2 });
  });

  it("blocks with missing, unsigned and expired agreements, and creates no statement row", async () => {
    const none = await basic({ agreement: null });
    const r1 = await create(none.siteId);
    expect(r1.data.created).toBe(false);
    expect(r1.data.preview.calculation.blockers.map((b) => b.code)).toContain("AGREEMENT_MISSING");

    const unsigned = await basic({ agreement: { signedConfirmed: false } });
    expect((await create(unsigned.siteId)).data.preview.calculation.blockers.map((b) => b.code)).toContain("AGREEMENT_UNSIGNED");

    const expired = await basic({ agreement: { effectiveTo: "2024-03-15" } });
    expect((await create(expired.siteId)).data.preview.calculation.blockers.map((b) => b.code)).toContain("AGREEMENT_NOT_EFFECTIVE");
    for (const id of [none.siteId, unsigned.siteId, expired.siteId]) expect(Number((await q(`SELECT count(*)::int n FROM settlement WHERE site_id = $1`, [id])).rows[0].n)).toBe(0);
  });
});

describe("draft, recompute and approval", () => {
  it("creates a draft from verified payments only, with the share rounded down and refs masked", async () => {
    const f = await basic();
    await reportedPayment(database.pool, f.invoiceId, 777);
    const out = await create(f.siteId);
    expect(out.data.created).toBe(true);
    const s = out.data.settlement!;
    expect(s).toMatchObject({ status: "DRAFT", revision: 1, shareBps: 2000, attributableReceiptsPesewas: "10000", amountDuePesewas: "2000" });
    const detail = await svc.getSettlement(db(), ctx(), s.id);
    expect(detail.snapshot!.calculation.warnings.map((w) => w.code)).toContain("PAYMENT_AWAITING_VERIFICATION");
    expect(detail.snapshot!.calculation.exclusions.map((e) => e.reason)).toContain("PAYMENT_REPORTED");
    const ref = (await q(`SELECT reference FROM payment_record WHERE id = $1`, [f.paymentId])).rows[0].reference as string;
    expect(JSON.stringify(detail)).not.toContain(ref);
    expect(detail.snapshot!.calculation.breakdown[0]!.paymentReference).toBe(`***${ref.slice(-4)}`);
    expect(detail.live).toMatchObject({ stale: false, status: "OK" });
    // a second statement for the same period is refused
    await expect(create(f.siteId)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
  });

  it("approving over a REPORTED payment needs an explicit acknowledgement, which is audited as a count only", async () => {
    const f = await basic();
    await reportedPayment(database.pool, f.invoiceId, 777);
    const d = (await create(f.siteId)).data.settlement!;
    const detail = await svc.getSettlement(db(), ctx(), d.id);
    expect(detail.live).toMatchObject({ reportedPayments: 1 });
    for (const extra of [{}, { acknowledgeReportedPayments: false }]) {
      await expect(svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash, ...extra }, {}, { now: AFTER })).rejects.toMatchObject({ code: "TRANSITION_BLOCKED", fields: { reportedPayments: expect.any(String) } });
    }
    expect((await q(`SELECT status FROM settlement WHERE id = $1`, [d.id])).rows[0].status).toBe("DRAFT");
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE entity_id = $1 AND action = 'SETTLEMENT_APPROVED'`, [d.id])).rows[0].n).toBe(0);
    const ok = await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash, acknowledgeReportedPayments: true }, {}, { now: AFTER });
    expect(ok.data.status).toBe("APPROVED");
    const meta = (await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'SETTLEMENT_APPROVED'`, [d.id])).rows[0].metadata;
    expect(meta).toMatchObject({ reportedPaymentsAcknowledged: 1 });
    // No reported payment: no acknowledgement is needed (covered by every other approval in this file).
  });

  it("recompute follows current facts and enforces expectedVersion", async () => {
    const f = await basic();
    const s = (await create(f.siteId)).data.settlement!;
    const b2 = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: f.screenId, media: 3_001 }]);
    await verifiedPayment(database.pool, b2.invoiceId, staffId, 3_001, "2024-03-21T00:00:00Z");
    expect((await svc.getSettlement(db(), ctx(), s.id)).live).toMatchObject({ stale: true });
    const re = await svc.recomputeSettlement(db(), ctx(), s.id, { expectedVersion: s.version }, "req_t");
    expect(re.settlement).toMatchObject({ attributableReceiptsPesewas: "13001", amountDuePesewas: "2600", version: s.version + 1 });
    expect(re.live).toMatchObject({ stale: false });
    await expect(svc.recomputeSettlement(db(), ctx(), s.id, { expectedVersion: s.version })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
  });

  it("a refund that exceeds attributable receipts is blocked for manual review and writes nothing", async () => {
    const f = await basic();
    const s = (await create(f.siteId)).data.settlement!;
    const b2 = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: f.screenId, media: 4_000 }]);
    const p2 = await verifiedPayment(database.pool, b2.invoiceId, staffId, 4_000, "2024-02-20T00:00:00Z");
    await refund(database.pool, b2.invoiceId, p2, staffId, 4_000, "2024-03-12T00:00:00Z");
    await refund(database.pool, f.invoiceId, f.paymentId, staffId, 10_000, "2024-03-13T00:00:00Z");
    const before = (await q(`SELECT input_hash, version FROM settlement WHERE id = $1`, [s.id])).rows[0];
    await expect(svc.recomputeSettlement(db(), ctx(), s.id, { expectedVersion: s.version })).rejects.toMatchObject({ code: "TRANSITION_BLOCKED" });
    expect((await q(`SELECT input_hash, version FROM settlement WHERE id = $1`, [s.id])).rows[0]).toEqual(before);
    const preview = await svc.previewSettlement(db(), ctx(), { siteId: f.siteId, period: MARCH });
    expect(preview.calculation.blockers.map((x) => x.code)).toContain("NEGATIVE_NET_NEEDS_MANUAL_REVIEW");
    await expect(svc.approveSettlement(db(), ctx(), s.id, { expectedVersion: s.version, expectedInputHash: s.inputHash }, {}, { now: AFTER })).rejects.toMatchObject({ code: "TRANSITION_BLOCKED" });
  });

  it("approval snapshots every input; later changes never alter it and the trigger rejects edits", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const detail = await svc.getSettlement(db(), ctx(), d.id);
    // a stale expected hash blocks approval and approves nothing
    await expect(svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: "0".repeat(64) }, {}, { now: AFTER })).rejects.toMatchObject({ code: "TRANSITION_BLOCKED" });
    expect((await q(`SELECT status FROM settlement WHERE id = $1`, [d.id])).rows[0].status).toBe("DRAFT");
    // the period must have ended
    await expect(svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: new Date("2024-03-20T00:00:00Z") })).rejects.toMatchObject({ code: "TRANSITION_BLOCKED" });
    const approved = await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER });
    expect(approved.data).toMatchObject({ status: "APPROVED", amountDuePesewas: "2000", approvedBy: staffId });
    const frozen = (await q(`SELECT snapshot, input_hash, host_agreement_id FROM settlement WHERE id = $1`, [d.id])).rows[0];
    expect(frozen.snapshot.calculation.includedPaymentIds).toEqual([f.paymentId]);
    expect(frozen.host_agreement_id).toBe(detail.agreement!.id);

    // changing facts afterwards (new agreement version, new payment, refund) does not alter the approved row
    await svc.createAgreement(db(), ctx(), f.siteId, agreementBody({ shareBps: 5000 }));
    const b2 = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: f.screenId, media: 900 }]);
    await verifiedPayment(database.pool, b2.invoiceId, staffId, 900, "2024-03-30T00:00:00Z");
    await refund(database.pool, f.invoiceId, f.paymentId, staffId, 100, "2024-03-31T00:00:00Z");
    const again = (await q(`SELECT snapshot, input_hash, amount_due_pesewas FROM settlement WHERE id = $1`, [d.id])).rows[0];
    expect(again.snapshot).toEqual(frozen.snapshot);
    expect(again.input_hash).toBe(frozen.input_hash);
    expect(Number(again.amount_due_pesewas)).toBe(2000);
    await expectPgError(q(`UPDATE settlement SET amount_due_pesewas = 1 WHERE id = $1`, [d.id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET snapshot = '{}'::jsonb WHERE id = $1`, [d.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM settlement WHERE id = $1`, [d.id]), PG.integrity);
    await expect(svc.recomputeSettlement(db(), ctx(), d.id, { expectedVersion: approved.data.version })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    // the audit row has ids, codes and amounts only
    const audit = (await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'SETTLEMENT_APPROVED'`, [d.id])).rows[0].metadata;
    expect(audit).toMatchObject({ amountDuePesewas: "2000", shareBps: 2000 });
    const ref = (await q(`SELECT reference FROM payment_record WHERE id = $1`, [f.paymentId])).rows[0].reference as string;
    expect(JSON.stringify((await q(`SELECT metadata FROM audit_event WHERE entity_type IN ('settlement', 'host_agreement')`)).rows)).not.toContain(ref);
  });

  it("stale hash after an input change blocks approval until recomputed", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const b2 = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: f.screenId, media: 500 }]);
    await verifiedPayment(database.pool, b2.invoiceId, staffId, 500, "2024-03-30T00:00:00Z");
    await expect(svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER })).rejects.toMatchObject({ code: "TRANSITION_BLOCKED", fields: { inputs: expect.any(String) } });
    const re = await svc.recomputeSettlement(db(), ctx(), d.id, { expectedVersion: d.version });
    await expect(svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: re.settlement.version, expectedInputHash: re.settlement.inputHash }, {}, { now: AFTER })).resolves.toBeDefined();
  });

  it("concurrent approvals have exactly one winner", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const body = { expectedVersion: d.version, expectedInputHash: d.inputHash };
    const results = await Promise.allSettled([1, 2, 3].map(() => svc.approveSettlement(db(), ctx(), d.id, body, {}, { now: AFTER })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect((r.reason as { code: string }).code).toMatch(/VERSION_CONFLICT|INVALID_TRANSITION/);
    expect(Number((await q(`SELECT count(*)::int n FROM audit_event WHERE entity_id = $1 AND action = 'SETTLEMENT_APPROVED'`, [d.id])).rows[0].n)).toBe(1);
  });

  it("an Idempotency-Key replays the first approval byte for byte", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const body = { expectedVersion: d.version, expectedInputHash: d.inputHash };
    const first = await svc.approveSettlement(db(), ctx(), d.id, body, { idempotencyKey: "approve-key-0001" }, { now: AFTER });
    const replay = await svc.approveSettlement(db(), ctx(), d.id, body, { idempotencyKey: "approve-key-0001" }, { now: AFTER });
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.data).toEqual(first.data);
    await expect(svc.approveSettlement(db(), ctx(), d.id, { ...body, expectedVersion: 99 }, { idempotencyKey: "approve-key-0001" }, { now: AFTER })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });
});

describe("attribution and exclusions", () => {
  it("excludes wall lines, other sites, other months, unverified states, tax and production", async () => {
    const s = await statementSite(database.pool);
    const other = await statementSite(database.pool);
    await svc.createAgreement(db(), ctx(), s.siteId, agreementBody());
    // one booking with a SCREEN line (this site), a WALL line (this site), and a SCREEN line on another site: allocation across all three
    const b = await statementBooking(database.pool, { staffId, orgId }, [
      { placementId: s.screenId, media: 6_000, production: 500, tax: 300 },
      { placementId: s.wallId, format: "WALL", media: 2_000 },
      { placementId: other.screenId, media: 1_200 },
    ]);
    expect(b.total).toBe(6_800 + 2_000 + 1_200);
    await verifiedPayment(database.pool, b.invoiceId, staffId, 10_000, "2024-03-05T00:00:00Z");
    const preview = await svc.previewSettlement(db(), ctx(), { siteId: s.siteId, period: MARCH });
    const calc = preview.calculation;
    expect(calc.status).toBe("OK");
    // the cash 10000 equals the invoice total, so the screen line gets exactly its media (6000); tax and production are left out
    expect(calc.grossAttributablePesewas).toBe("6000");
    expect(calc.sharePesewas).toBe("1200");
    expect(calc.exclusions.map((e) => e.reason)).toEqual(expect.arrayContaining(["WALL_PLACEMENT", "TAX_AND_PRODUCTION"]));
    // the other site sees only its own line
    await svc.createAgreement(db(), ctx(), other.siteId, agreementBody({ shareBps: 1000 }));
    expect((await svc.previewSettlement(db(), ctx(), { siteId: other.siteId, period: MARCH })).calculation.grossAttributablePesewas).toBe("1200");
    // a payment verified in another month belongs to that month
    const feb = await svc.previewSettlement(db(), ctx(), { siteId: s.siteId, period: "2024-02" });
    expect(feb.calculation.grossAttributablePesewas).toBe("0");
    expect(feb.calculation.exclusions.map((e) => e.reason)).toContain("OUTSIDE_PERIOD");
  });

  it("report reconciliation shows a published report or exception, read only, never in the arithmetic", async () => {
    const f = await basic();
    const none = await svc.previewSettlement(db(), ctx(), { siteId: f.siteId, period: MARCH });
    expect(none.reports).toEqual([expect.objectContaining({ bookingId: f.bookingId, source: "NONE" })]);
    await insertRow(database.pool, "booking_gate_record", { booking_id: f.bookingId, gate: "REPORT_EVIDENCE", kind: "EXCEPTION", reason: "SYNTHETIC no logs", recorded_by: staffId });
    const withException = await svc.previewSettlement(db(), ctx(), { siteId: f.siteId, period: MARCH });
    expect(withException.reports[0]!.source).toBe("EXCEPTION");
    expect(withException.calculation.inputHash).toBe(none.calculation.inputHash);
  });
});

describe("payout", () => {
  async function approved() {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const a = await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER });
    return { f, a: a.data };
  }
  const pay = (id: string, version: number, extra: Record<string, unknown> = {}) => ({ expectedVersion: version, method: "BANK", externalReference: "SYNTHETIC-BANK-REF-4321", paidOn: "2024-04-10", amountPesewas: 2000, ...extra });

  it("needs an approved statement, an amount that matches or a documented partial, and a past date", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    await expect(svc.recordPayout(db(), ctx(), d.id, pay(d.id, d.version), {}, { now: AFTER })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    const a = (await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER })).data;
    await expect(svc.recordPayout(db(), ctx(), d.id, pay(d.id, a.version, { amountPesewas: 2001 }), {}, { now: AFTER })).rejects.toMatchObject({ fields: { amountPesewas: expect.any(String) } });
    await expect(svc.recordPayout(db(), ctx(), d.id, pay(d.id, a.version, { amountPesewas: 1500 }), {}, { now: AFTER })).rejects.toMatchObject({ fields: { partialReason: expect.any(String) } });
    await expect(svc.recordPayout(db(), ctx(), d.id, pay(d.id, a.version, { paidOn: "2030-01-01" }), {}, { now: AFTER })).rejects.toMatchObject({ fields: { paidOn: expect.any(String) } });
    await expect(svc.recordPayout(db(), ctx(), d.id, pay(d.id, a.version, { method: "CASH" }), {}, { now: AFTER })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(svc.recordPayout(db(), ctx(), d.id, pay(d.id, a.version - 1), {}, { now: AFTER })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(Number((await q(`SELECT count(*)::int n FROM settlement_payout WHERE settlement_id = $1`, [d.id])).rows[0].n)).toBe(0);
  });

  it("records a manual payout once, freezes the statement and never audits the reference", async () => {
    const { a } = await approved();
    const done = await svc.recordPayout(db(), ctx(), a.id, pay(a.id, a.version), { idempotencyKey: "payout-key-0001" }, { now: AFTER });
    expect(done.data.settlement.status).toBe("PAID");
    expect(done.data.payout).toMatchObject({ method: "BANK", amountPesewas: "2000", partialReason: null, externalReferenceMasked: "***4321" });
    const replay = await svc.recordPayout(db(), ctx(), a.id, pay(a.id, a.version), { idempotencyKey: "payout-key-0001" }, { now: AFTER });
    expect(replay.replayed).toBe(true);
    await expect(svc.recordPayout(db(), ctx(), a.id, pay(a.id, a.version + 1), {}, { now: AFTER })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expectPgError(q(`UPDATE settlement SET amount_due_pesewas = 5 WHERE id = $1`, [a.id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement_payout SET amount_pesewas = 5 WHERE settlement_id = $1`, [a.id]), PG.integrity);
    const audits = JSON.stringify((await q(`SELECT metadata FROM audit_event WHERE entity_id = $1`, [a.id])).rows);
    expect(audits).not.toContain("SYNTHETIC-BANK-REF-4321");
    expect((await q(`SELECT manual_paid_ref FROM settlement WHERE id = $1`, [a.id])).rows[0].manual_paid_ref).toBe("***4321");
  });

  it("accepts a lower amount with a reason", async () => {
    const { a } = await approved();
    const done = await svc.recordPayout(db(), ctx(), a.id, pay(a.id, a.version, { amountPesewas: 1500, method: "MOMO", partialReason: "SYNTHETIC remainder next month" }), {}, { now: AFTER });
    expect(done.data.payout).toMatchObject({ amountPesewas: "1500", partialReason: "SYNTHETIC remainder next month", method: "MOMO" });
  });
});

describe("revisions", () => {
  it("a correction is a new revision that references the previous one and leaves history intact", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    await expect(svc.createRevision(db(), ctx(), d.id, { reason: "SYNTHETIC" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    const a = (await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER })).data;
    const b2 = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: f.screenId, media: 1_000 }]);
    await verifiedPayment(database.pool, b2.invoiceId, staffId, 1_000, "2024-03-29T00:00:00Z");
    const rev = await svc.createRevision(db(), ctx(), a.id, { reason: "SYNTHETIC late receipt" });
    expect(rev.settlement).toMatchObject({ revision: 2, status: "DRAFT", supersedesId: a.id, amountDuePesewas: "2200" });
    expect(rev.revisions.map((r) => r.revision)).toEqual([1, 2]);
    expect(rev.snapshot!.revisionReason).toBe("SYNTHETIC late receipt");
    const old = (await q(`SELECT status, amount_due_pesewas, version FROM settlement WHERE id = $1`, [a.id])).rows[0];
    expect(old).toMatchObject({ status: "APPROVED", version: a.version });
    expect(Number(old.amount_due_pesewas)).toBe(2000);
    // only the latest revision can be corrected, and the unique key holds
    await expect(svc.createRevision(db(), ctx(), a.id, { reason: "SYNTHETIC again" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expectPgError(insertRow(database.pool, "settlement", { site_id: f.siteId, period_start: "2024-03-01", period_end: "2024-04-01", revision: 2, share_bps: 2000, attributable_receipts_pesewas: 1, allocation_method: "x", amount_due_pesewas: 0, created_by: staffId }), PG.unique, "settlement_site_period_revision_key");
    // the revision is approved like any statement
    const a2 = await svc.approveSettlement(db(), ctx(), rev.settlement.id, { expectedVersion: rev.settlement.version, expectedInputHash: rev.settlement.inputHash }, {}, { now: AFTER });
    expect(a2.data.status).toBe("APPROVED");
  });
});

describe("revision of a paid statement and zero due", () => {
  it("shows what was already paid and caps the correction payout at the net remaining, so it cannot double-pay", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const a = (await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER })).data;
    const paid = (await svc.recordPayout(db(), ctx(), a.id, { expectedVersion: a.version, method: "BANK", externalReference: "SYNTHETIC-REF-0001", paidOn: "2024-04-10", amountPesewas: 2000 }, {}, { now: AFTER })).data;
    expect(paid.previouslyPaidPesewas).toBe("0");
    expect(paid.netRemainingPesewas).toBe("2000");
    const b2 = await statementBooking(database.pool, { staffId, orgId }, [{ placementId: f.screenId, media: 1_000 }]);
    await verifiedPayment(database.pool, b2.invoiceId, staffId, 1_000, "2024-03-29T00:00:00Z");
    const rev = await svc.createRevision(db(), ctx(), paid.settlement.id, { reason: "SYNTHETIC late receipt" });
    expect(rev.settlement.amountDuePesewas).toBe("2200");
    expect(rev.previouslyPaidPesewas).toBe("2000");
    expect(rev.netRemainingPesewas).toBe("200");
    const a2 = (await svc.approveSettlement(db(), ctx(), rev.settlement.id, { expectedVersion: rev.settlement.version, expectedInputHash: rev.settlement.inputHash }, {}, { now: AFTER })).data;
    const body = (extra: Record<string, unknown> = {}) => ({ expectedVersion: a2.version, method: "BANK", externalReference: "SYNTHETIC-REF-0002", paidOn: "2024-04-11", amountPesewas: 200, ...extra });
    await expect(svc.recordPayout(db(), ctx(), a2.id, body({ amountPesewas: 2200 }), {}, { now: AFTER })).rejects.toMatchObject({ fields: { amountPesewas: expect.any(String) } });
    await expect(svc.recordPayout(db(), ctx(), a2.id, body({ amountPesewas: 100 }), {}, { now: AFTER })).rejects.toMatchObject({ fields: { partialReason: expect.any(String) } });
    const done = await svc.recordPayout(db(), ctx(), a2.id, body(), {}, { now: AFTER });
    expect(done.data.settlement.status).toBe("PAID");
    expect(done.data.payout).toMatchObject({ amountPesewas: "200", partialReason: null });
  });

  it("a statement with nothing due can be approved, stays approved and refuses a payout with a clear message", async () => {
    const f = await basic({ agreement: { shareBps: 0 } });
    const d = (await create(f.siteId)).data.settlement!;
    expect(d.amountDuePesewas).toBe("0");
    const a = (await svc.approveSettlement(db(), ctx(), d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }, {}, { now: AFTER })).data;
    expect(a.status).toBe("APPROVED");
    await expect(svc.recordPayout(db(), ctx(), a.id, { expectedVersion: a.version, method: "BANK", externalReference: "SYNTHETIC-REF-0003", paidOn: "2024-04-11", amountPesewas: 1 }, {}, { now: AFTER })).rejects.toMatchObject({ code: "INVALID_TRANSITION", message: expect.stringContaining("Nothing remains to pay") });
    const detail = await svc.getSettlement(db(), ctx(), a.id);
    expect(detail.netRemainingPesewas).toBe("0");
    expect(detail.settlement.status).toBe("APPROVED");
  });
});

describe("authorization", () => {
  it("every method rejects non-staff and inactive staff and changes nothing", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    const nonStaff = await insertRow(database.pool, "\"user\"", { id: `u_${randomUUID().slice(0, 8)}`, name: "SYNTHETIC", email: `${randomUUID().slice(0, 8)}@example.test`, email_verified: true });
    const inactive = await insertStaff(database.pool);
    await q(`UPDATE staff SET active = false WHERE user_id = $1`, [inactive]);
    const counts = async () => JSON.stringify((await q(`SELECT (SELECT count(*) FROM settlement) a, (SELECT count(*) FROM host_agreement) b, (SELECT count(*) FROM settlement_payout) c, (SELECT count(*) FROM audit_event) d`)).rows);
    const before = await counts();
    for (const userId of [nonStaff, inactive, "", "nobody"]) {
      const c = { userId };
      const calls: Array<Promise<unknown>> = [
        svc.listAgreements(db(), c, f.siteId),
        svc.createAgreement(db(), c, f.siteId, agreementBody()),
        svc.previewSettlement(db(), c, { siteId: f.siteId, period: MARCH }),
        svc.createSettlement(db(), c, { siteId: f.siteId, period: "2024-02" }),
        svc.listSettlementsAdmin(db(), c, {}),
        svc.getSettlement(db(), c, d.id),
        svc.recomputeSettlement(db(), c, d.id, { expectedVersion: d.version }),
        svc.approveSettlement(db(), c, d.id, { expectedVersion: d.version, expectedInputHash: d.inputHash }),
        svc.recordPayout(db(), c, d.id, { expectedVersion: 1 }),
        svc.createRevision(db(), c, d.id, { reason: "x" }),
        svc.prepareDownload(db(), c, d.id, "csv"),
      ];
      for (const r of await Promise.allSettled(calls)) {
        expect(r.status).toBe("rejected");
        expect((r as PromiseRejectedResult).reason).toMatchObject({ code: "FORBIDDEN" });
      }
    }
    expect(await counts()).toBe(before);
  });

  it("lists and filters statements and returns 404 for an unknown or malformed id", async () => {
    const f = await basic();
    const d = (await create(f.siteId)).data.settlement!;
    expect((await svc.listSettlementsAdmin(db(), ctx(), { siteId: f.siteId, period: MARCH, status: "DRAFT" })).map((s) => s.id)).toEqual([d.id]);
    expect(await svc.listSettlementsAdmin(db(), ctx(), { siteId: f.siteId, status: "PAID" })).toEqual([]);
    await expect(svc.listSettlementsAdmin(db(), ctx(), { status: "BOGUS" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(svc.getSettlement(db(), ctx(), randomUUID())).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(svc.getSettlement(db(), ctx(), "not-a-uuid")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("statement downloads", () => {
  it("escape HTML, neutralize spreadsheet formulas and carry the manual notice", async () => {
    const f = await basic();
    await q(`UPDATE site SET internal_name = $2 WHERE id = $1`, [f.siteId, `=HYPERLINK("http://x")<script>alert(1)</script>`]);
    const d = (await create(f.siteId)).data.settlement!;
    const detail = await svc.getSettlement(db(), ctx(), d.id);
    const html = renderStatementHtml(detail);
    const csv = renderStatementCsv(detail);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Prepared manually; no transfer is made by this system");
    expect(csv).toContain("Prepared manually; no transfer is made by this system");
    expect(csv).toContain(`'=HYPERLINK`);
    expect(csv).not.toMatch(/(^|\r\n|,)=HYPERLINK/);
    const ref = (await q(`SELECT reference FROM payment_record WHERE id = $1`, [f.paymentId])).rows[0].reference as string;
    expect(html + csv).not.toContain(ref);
    expect(html).toContain(`***${ref.slice(-4)}`);
  });
});

describe("determinism", () => {
  it("the same facts give the same hash across reads", async () => {
    const f = await basic();
    const a = await svc.previewSettlement(db(), ctx(), { siteId: f.siteId, period: MARCH });
    const b = await svc.previewSettlement(db(), ctx(), { siteId: f.siteId, period: MARCH });
    expect(a.calculation.inputHash).toBe(b.calculation.inputHash);
  });
});
