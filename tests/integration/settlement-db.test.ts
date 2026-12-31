import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { expectPgError, insertSite, insertStaff, PG } from "./helpers/fixtures";
import { insertRow } from "./helpers/release-b";

/** B10 schema guards (ADR 0013): append-only agreements and payouts, frozen approved and paid settlements, no default share. */
let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

async function fixture() {
  const staffId = await insertStaff(database.pool);
  const siteId = await insertSite(database.pool);
  const agreementId = await insertRow(database.pool, "host_agreement", {
    site_id: siteId,
    version: 1,
    share_bps: 2000,
    effective_from: "2031-01-01",
    agreement_reference: "SYNTHETIC-AGR-1",
    signed_on: "SYNTHETIC",
    signed_confirmed: true,
    allocation_method: "SYNTHETIC pro rata",
    created_by: staffId,
  });
  const draft = async (extra: Record<string, unknown> = {}) =>
    insertRow(database.pool, "settlement", {
      site_id: siteId,
      period_start: "2031-03-01",
      period_end: "2031-04-01",
      share_bps: 2000,
      attributable_receipts_pesewas: 10_000,
      allocation_method: "SYNTHETIC pro rata",
      amount_due_pesewas: 2000,
      host_agreement_id: agreementId,
      input_hash: "b".repeat(64),
      calculator_version: "b10-1",
      snapshot: JSON.stringify({ synthetic: true }),
      created_by: staffId,
      ...extra,
    });
  const approve = (id: string) => q(`UPDATE settlement SET status = 'APPROVED', approved_by = $2, approved_at = now(), version = version + 1 WHERE id = $1`, [id, staffId]);
  return { staffId, siteId, agreementId, draft, approve };
}

describe("host_agreement", () => {
  it("has no default share and validates the share, dates and text", async () => {
    const f = await fixture();
    const base = { site_id: f.siteId, version: 2, effective_from: "2031-01-01", agreement_reference: "R", signed_on: "S", allocation_method: "M", created_by: f.staffId };
    await expectPgError(insertRow(database.pool, "host_agreement", base), "23502");
    await expectPgError(insertRow(database.pool, "host_agreement", { ...base, share_bps: 10_001 }), PG.check, "host_agreement_share_check");
    await expectPgError(insertRow(database.pool, "host_agreement", { ...base, share_bps: -1 }), PG.check, "host_agreement_share_check");
    await expectPgError(insertRow(database.pool, "host_agreement", { ...base, share_bps: 0, effective_to: "2031-01-01" }), PG.check, "host_agreement_range_check");
    await expectPgError(insertRow(database.pool, "host_agreement", { ...base, share_bps: 0, agreement_reference: "  " }), PG.check, "host_agreement_text_check");
    await expectPgError(insertRow(database.pool, "host_agreement", { ...base, share_bps: 20, version: 1 }), PG.unique, "host_agreement_site_version_key");
    const id = await insertRow(database.pool, "host_agreement", { ...base, share_bps: 0 });
    const row = (await q(`SELECT signed_confirmed FROM host_agreement WHERE id = $1`, [id])).rows[0];
    expect(row.signed_confirmed).toBe(false);
  });

  it("is append-only: no update, no delete, and a site with agreements cannot be deleted", async () => {
    const f = await fixture();
    await expectPgError(q(`UPDATE host_agreement SET share_bps = 1 WHERE id = $1`, [f.agreementId]), PG.integrity);
    await expectPgError(q(`DELETE FROM host_agreement WHERE id = $1`, [f.agreementId]), PG.integrity);
    await expectPgError(q(`DELETE FROM site WHERE id = $1`, [f.siteId]), PG.restrict, "host_agreement_site_id_site_id_fk");
  });
});

describe("settlement guard", () => {
  it("draft rows can be recomputed but not moved to another site, period, revision or lineage", async () => {
    const f = await fixture();
    const id = await f.draft();
    await q(`UPDATE settlement SET attributable_receipts_pesewas = 20000, amount_due_pesewas = 4000, input_hash = $2, version = version + 1 WHERE id = $1`, [id, "c".repeat(64)]);
    await expectPgError(q(`UPDATE settlement SET period_start = '2031-02-01', period_end = '2031-03-01' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET revision = 2 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET site_id = $2 WHERE id = $1`, [id, await insertSite(database.pool)]), PG.integrity);
    await q(`DELETE FROM settlement WHERE id = $1`, [id]);
  });

  it("an approved settlement rejects every edit and delete, and only the PAID transition is allowed", async () => {
    const f = await fixture();
    const id = await f.draft();
    await f.approve(id);
    await expectPgError(q(`UPDATE settlement SET amount_due_pesewas = 1 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET share_bps = 1, amount_due_pesewas = 1 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET input_hash = $2 WHERE id = $1`, [id, "d".repeat(64)]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET snapshot = '{}' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET host_agreement_id = NULL WHERE id = $1`, [id]), [PG.integrity, PG.check].flat());
    await expectPgError(q(`UPDATE settlement SET status = 'DRAFT', approved_by = NULL, approved_at = NULL WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`DELETE FROM settlement WHERE id = $1`, [id]), PG.integrity);
    // PAID that also edits money is refused.
    await expectPgError(q(`UPDATE settlement SET status = 'PAID', paid_at = now(), manual_paid_ref = 'SYN', amount_due_pesewas = 1 WHERE id = $1`, [id]), PG.integrity);
    await q(`UPDATE settlement SET status = 'PAID', paid_at = now(), manual_paid_ref = 'SYNTHETIC-REF', version = version + 1 WHERE id = $1`, [id]);
  });

  it("a paid settlement is final", async () => {
    const f = await fixture();
    const id = await f.draft();
    await f.approve(id);
    await q(`UPDATE settlement SET status = 'PAID', paid_at = now(), manual_paid_ref = 'SYNTHETIC-REF' WHERE id = $1`, [id]);
    await expectPgError(q(`UPDATE settlement SET manual_paid_ref = 'OTHER' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE settlement SET version = version + 1 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`DELETE FROM settlement WHERE id = $1`, [id]), PG.integrity);
  });

  it("a draft cannot skip approval to PAID", async () => {
    const f = await fixture();
    const id = await f.draft();
    await expectPgError(q(`UPDATE settlement SET status = 'PAID', approved_by = $2, approved_at = now(), paid_at = now(), manual_paid_ref = 'X' WHERE id = $1`, [id, f.staffId]), PG.integrity);
  });

  it("a frozen settlement needs its agreement, hash, calculator version and snapshot", async () => {
    const f = await fixture();
    const id = await f.draft({ period_start: "2031-05-01", period_end: "2031-06-01", input_hash: null });
    await expectPgError(f.approve(id), PG.check, "settlement_frozen_check");
    await expectPgError(f.draft({ period_start: "2031-06-01", period_end: "2031-07-01", input_hash: "XYZ" }), PG.check, "settlement_hash_check");
  });

  it("revisions are new rows linked to the one they correct, unique per site and period", async () => {
    const f = await fixture();
    const first = await f.draft();
    await f.approve(first);
    const second = await f.draft({ revision: 2, supersedes_id: first });
    await expectPgError(f.draft({ revision: 2, supersedes_id: first }), PG.unique, "settlement_site_period_revision_key");
    const row = (await q(`SELECT supersedes_id, status FROM settlement WHERE id = $1`, [second])).rows[0];
    expect(row).toEqual({ supersedes_id: first, status: "DRAFT" });
    expect((await q(`SELECT status FROM settlement WHERE id = $1`, [first])).rows[0].status).toBe("APPROVED");
    await expectPgError(q(`DELETE FROM settlement WHERE id = $1`, [first]), PG.integrity);
  });
});

describe("settlement_payout", () => {
  it("is append-only, one per settlement, with method and amount checks", async () => {
    const f = await fixture();
    const id = await f.draft();
    const payout = (extra: Record<string, unknown> = {}) => ({ settlement_id: id, method: "BANK", external_reference: "SYNTHETIC-REF", paid_on: "2031-04-05", amount_pesewas: 2000, recorded_by: f.staffId, ...extra });
    await expectPgError(insertRow(database.pool, "settlement_payout", payout({ method: "CASH" })), PG.check, "settlement_payout_method_check");
    await expectPgError(insertRow(database.pool, "settlement_payout", payout({ amount_pesewas: 0 })), PG.check, "settlement_payout_amount_check");
    await expectPgError(insertRow(database.pool, "settlement_payout", payout({ external_reference: " " })), PG.check, "settlement_payout_reference_check");
    await expectPgError(insertRow(database.pool, "settlement_payout", payout({ partial_reason: " " })), PG.check, "settlement_payout_reason_check");
    const pid = await insertRow(database.pool, "settlement_payout", payout({ method: "MOMO" }));
    await expectPgError(insertRow(database.pool, "settlement_payout", payout()), PG.unique, "settlement_payout_settlement_key");
    await expectPgError(q(`UPDATE settlement_payout SET amount_pesewas = 1 WHERE id = $1`, [pid]), PG.integrity);
    await expectPgError(q(`DELETE FROM settlement_payout WHERE id = $1`, [pid]), PG.integrity);
    await expectPgError(q(`DELETE FROM settlement WHERE id = $1`, [id]), PG.restrict, "settlement_payout_settlement_id_settlement_id_fk");
  });
});
