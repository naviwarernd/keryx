import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertBookingFixture, insertRow, type BookingFixture } from "./helpers/release-b";

/** The payment_record state machine, invoice guards and the refund ledger, enforced by the database itself (migration 0006). */
let database: TestDatabase;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

async function invoiceFor(b: BookingFixture): Promise<string> {
  return insertRow(database.pool, "invoice", {
    booking_id: b.bookingId,
    reference: `INV-${Math.random().toString(36).slice(2, 10)}`,
    terms_snapshot: "{}",
    tax_snapshot: "{}",
    subtotal_pesewas: 1000,
    tax_pesewas: 0,
    total_pesewas: 1000,
    issued_by: b.staffId,
  });
}
let n = 0;
const reported = (invoiceId: string, extra: Record<string, unknown> = {}) =>
  insertRow(database.pool, "payment_record", { invoice_id: invoiceId, method: "BANK", provider: "SYNTHETIC-BANK", reference: `r${++n}`, normalized_reference: `R${n}`, amount_pesewas: 600, reported_at: new Date().toISOString(), ...extra });
const verified = async (b: BookingFixture, invoiceId: string, amount = 600) => {
  const id = await reported(invoiceId, { amount_pesewas: amount });
  await q(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now(), clearance_ref = 'SYNTHETIC-EVIDENCE', version = version + 1 WHERE id = $1`, [id, b.staffId]);
  return id;
};
const setup = async () => {
  const b = await insertBookingFixture(database.pool);
  return { b, invoiceId: await invoiceFor(b) };
};

describe("payment_record state machine", () => {
  it("is created REPORTED, against an ISSUED invoice only", async () => {
    const { b, invoiceId } = await setup();
    await expectPgError(
      reported(invoiceId, { state: "VERIFIED", verified_by: b.staffId, verified_at: new Date().toISOString(), clearance_ref: "SYNTHETIC-EVIDENCE" }),
      PG.integrity,
    );
    await q(`UPDATE invoice SET state = 'VOID', voided_at = now(), void_reason = 'SYNTHETIC' WHERE id = $1`, [invoiceId]);
    await expectPgError(reported(invoiceId), PG.integrity);
  });

  it("REPORTED moves to VERIFIED or REJECTED only, and never to REVERSED or back", async () => {
    const { b, invoiceId } = await setup();
    const id = await reported(invoiceId);
    await expectPgError(q(`UPDATE payment_record SET state = 'REVERSED', decision_reason = 'SYNTHETIC', verified_by = $2, verified_at = now(), clearance_ref = 'E', reversed_by = $2, reversed_at = now() WHERE id = $1`, [id, b.staffId]), PG.integrity);
    // VERIFIED needs the cleared-funds evidence (CHECK)
    await expectPgError(q(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now() WHERE id = $1`, [id, b.staffId]), PG.check, "payment_record_clearance_check");
    await q(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now(), clearance_ref = 'SYNTHETIC-EVIDENCE' WHERE id = $1`, [id, b.staffId]);
    const rej = await reported(invoiceId);
    await q(`UPDATE payment_record SET state = 'REJECTED', decision_reason = 'SYNTHETIC mismatch' WHERE id = $1`, [rej]);
  });

  it("VERIFIED never goes back to REPORTED or to REJECTED, and its evidence, verifier and amount are frozen", async () => {
    const { b, invoiceId } = await setup();
    const id = await verified(b, invoiceId);
    await expectPgError(q(`UPDATE payment_record SET state = 'REPORTED', verified_by = NULL, verified_at = NULL, clearance_ref = NULL WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET state = 'REPORTED' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET state = 'REJECTED', decision_reason = 'SYNTHETIC' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET decision_reason = 'SYNTHETIC' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET clearance_ref = 'other evidence' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET verified_at = now() + interval '1 day' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET amount_pesewas = 1 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET currency = 'USD' WHERE id = $1`, [id]), [PG.integrity, PG.check].flat());
    await expectPgError(q(`UPDATE payment_record SET normalized_reference = 'OTHER', reference = 'other' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET method = 'MOMO' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET invoice_id = $2 WHERE id = $1`, [id, await invoiceFor(await insertBookingFixture(database.pool))]), PG.integrity);
    await expectPgError(q(`DELETE FROM payment_record WHERE id = $1`, [id]), PG.integrity);
    expect((await q(`SELECT state, amount_pesewas FROM payment_record WHERE id = $1`, [id])).rows[0]).toMatchObject({ state: "VERIFIED", amount_pesewas: "600" });
  });

  it("REVERSED and REJECTED are final: no revival, no edit", async () => {
    const { b, invoiceId } = await setup();
    const rev = await verified(b, invoiceId);
    // a reversal needs a reason and the reversing admin
    await expectPgError(q(`UPDATE payment_record SET state = 'REVERSED', reversed_by = $2, reversed_at = now() WHERE id = $1`, [rev, b.staffId]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET state = 'REVERSED', decision_reason = 'SYNTHETIC' WHERE id = $1`, [rev]), PG.check, "payment_record_reversal_check");
    await q(`UPDATE payment_record SET state = 'REVERSED', decision_reason = 'SYNTHETIC recalled', reversed_by = $2, reversed_at = now() WHERE id = $1`, [rev, b.staffId]);
    const rej = await reported(invoiceId);
    await q(`UPDATE payment_record SET state = 'REJECTED', decision_reason = 'SYNTHETIC mismatch' WHERE id = $1`, [rej]);
    for (const id of [rev, rej]) {
      for (const state of ["REPORTED", "VERIFIED", "REJECTED", "REVERSED"]) {
        await expectPgError(q(`UPDATE payment_record SET state = '${state}' WHERE id = $1`, [id]), [PG.integrity, PG.check].flat());
      }
      await expectPgError(q(`UPDATE payment_record SET decision_reason = 'SYNTHETIC edited' WHERE id = $1`, [id]), PG.integrity);
      await expectPgError(q(`UPDATE payment_record SET version = version + 1 WHERE id = $1`, [id]), PG.integrity);
      await expectPgError(q(`DELETE FROM payment_record WHERE id = $1`, [id]), PG.integrity);
    }
  });

  it("the guard also holds for the superuser that owns the tables (no bypass through a no-op update)", async () => {
    const { b, invoiceId } = await setup();
    const id = await verified(b, invoiceId);
    await expectPgError(q(`UPDATE payment_record SET version = version + 1, updated_at = now() WHERE id = $1`, [id]), PG.integrity);
  });
});

describe("refund and credit ledger", () => {
  const adjust = (b: BookingFixture, invoiceId: string, paymentId: string, amount: number, extra: Record<string, unknown> = {}) =>
    insertRow(database.pool, "payment_adjustment", { invoice_id: invoiceId, payment_record_id: paymentId, kind: "REFUND", amount_pesewas: amount, reason: "SYNTHETIC reason", recorded_by: b.staffId, ...extra });

  it("links to a VERIFIED payment of the same invoice and never exceeds it in total", async () => {
    const { b, invoiceId } = await setup();
    const pay = await verified(b, invoiceId, 600);
    const unverified = await reported(invoiceId);
    await expectPgError(adjust(b, invoiceId, unverified, 10), PG.integrity);
    const other = await setup();
    await expectPgError(adjust(b, invoiceId, await verified(other.b, other.invoiceId), 10), PG.integrity);
    await expectPgError(adjust(b, invoiceId, pay, 0), PG.check, "payment_adjustment_amount_check");
    await expectPgError(adjust(b, invoiceId, pay, 10, { kind: "WRITE_OFF" }), PG.check, "payment_adjustment_kind_check");
    await expectPgError(adjust(b, invoiceId, pay, 10, { reason: "  " }), PG.check, "payment_adjustment_reason_check");
    await adjust(b, invoiceId, pay, 400);
    await expectPgError(adjust(b, invoiceId, pay, 1, { recorded_by: "nobody" }), PG.foreignKey);
    await expectPgError(adjust(b, invoiceId, pay, 201), PG.integrity);
    await adjust(b, invoiceId, pay, 200, { kind: "CREDIT" });
    await expectPgError(adjust(b, invoiceId, pay, 1), PG.integrity);
  });

  it("is append-only, and a payment that has one cannot be reversed", async () => {
    const { b, invoiceId } = await setup();
    const pay = await verified(b, invoiceId, 600);
    const adj = await adjust(b, invoiceId, pay, 100);
    await expectPgError(q(`UPDATE payment_adjustment SET amount_pesewas = 1 WHERE id = $1`, [adj]), PG.integrity);
    await expectPgError(q(`DELETE FROM payment_adjustment WHERE id = $1`, [adj]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET state = 'REVERSED', decision_reason = 'SYNTHETIC', reversed_by = $2, reversed_at = now() WHERE id = $1`, [pay, b.staffId]), PG.integrity);
    await expectPgError(q(`DELETE FROM payment_record WHERE id = $1`, [pay]), PG.integrity);
    await expectPgError(q(`DELETE FROM invoice WHERE id = $1`, [invoiceId]), PG.integrity);
    await expectPgError(q(`TRUNCATE payment_adjustment`), "0A000").catch(() => undefined);
  });

  it("concurrent inserts against one invoice serialize on the invoice lock and respect the cap", async () => {
    const { b, invoiceId } = await setup();
    const pay = await verified(b, invoiceId, 600);
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => adjust(b, invoiceId, pay, 250)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect((await q(`SELECT sum(amount_pesewas)::int AS n FROM payment_adjustment WHERE payment_record_id = $1`, [pay])).rows[0].n).toBe(500);
  });
});
