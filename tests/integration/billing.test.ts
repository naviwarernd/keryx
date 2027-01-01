import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminError } from "../../src/modules/admin/errors";
import * as billing from "../../src/modules/billing/service";
import * as bookings from "../../src/modules/bookings/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { at, confirmedBooking, paymentBody, verifyBody } from "./helpers/billing";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertOrganization } from "./helpers/release-b";

let database: TestDatabase;
let admin: TestStaff;
let outsider: TestStaff;
let orgId: string;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected AdminError");
};
const book = (amounts?: Parameters<typeof confirmedBooking>[3]) => confirmedBooking(database, admin.id, orgId, amounts);
const report = (invoiceId: string, amount: number | string, extra: Record<string, unknown> = {}) => billing.recordPayment(db(), ctx(), invoiceId, paymentBody(amount, extra));
const newest = (b: Awaited<ReturnType<typeof billing.recordPayment>>) => b.payments[b.payments.length - 1]!;
const verify = (paymentId: string, version = 1, extra: Record<string, unknown> = {}) => billing.verifyPayment(db(), ctx(), paymentId, verifyBody(version, extra));
const count = async (table: string) => (await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

beforeAll(async () => {
  database = await createMigratedDatabase();
  admin = await makeStaff(database);
  outsider = await makeStaff(database, { asStaff: false });
  orgId = await insertOrganization(database.pool);
});
afterAll(async () => {
  await database.drop();
});

describe("invoice at confirm", () => {
  it("snapshots the accepted quote totals exactly, in pesewas, with a unique reference and no recalculation", async () => {
    const b = await book({ media: 1000, production: 100, discount: 50, tax: 20 });
    const quote = (await q(`SELECT subtotal_pesewas, tax_pesewas, total_pesewas FROM quote WHERE id = $1`, [b.quoteId])).rows[0];
    expect(b.invoice).toMatchObject({ state: "ISSUED", currency: "GHS", subtotalPesewas: String(quote.subtotal_pesewas), taxPesewas: String(quote.tax_pesewas), totalPesewas: String(quote.total_pesewas) });
    expect(b.invoice.totalPesewas).toBe("1070");
    expect(BigInt(b.invoice.subtotalPesewas) + BigInt(b.invoice.taxPesewas)).toBe(BigInt(b.invoice.totalPesewas));
    expect(b.invoice.reference).toMatch(/^INV-[A-HJ-NP-Z2-9]{8}$/);
    const row = (await q(`SELECT * FROM invoice WHERE id = $1`, [b.invoice.id])).rows[0];
    expect(row.issued_by).toBe(admin.id);
    expect(row.tax_snapshot.labels).toEqual(["SYNTHETIC levy"]);
  });

  it("the database refuses an invoice whose totals differ from the accepted quote, a second ISSUED invoice and a non-ISSUED insert", async () => {
    const b = await book();
    const ins = (extra: Record<string, unknown>) =>
      q(`INSERT INTO invoice (booking_id, reference, terms_snapshot, tax_snapshot, subtotal_pesewas, tax_pesewas, total_pesewas, issued_by) VALUES ($1, $2, '{}', '{}', $3, $4, $5, $6)`, [
        b.booking.id,
        `INV-T${Math.random().toString(36).slice(2, 9)}`,
        extra.subtotal ?? 1050,
        extra.tax ?? 20,
        extra.total ?? 1070,
        admin.id,
      ]);
    await expectPgError(ins({}), PG.unique, "invoice_booking_issued_key");
    await billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "Issued in error" });
    await expectPgError(ins({ subtotal: 1000, tax: 70, total: 1070 }), PG.integrity);
    await expectPgError(ins({ total: 1071 }), PG.check, "invoice_amounts_check");
    await ins({});
  });

  it("an invoice can be voided with a reason and reissued from the same quote snapshot; corrections never overwrite", async () => {
    const b = await book();
    expect((await errOf(billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "" }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 9, reason: "Wrong wording" }))).code).toBe("VERSION_CONFLICT");
    const voided = await billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "Wrong wording" });
    expect(voided.invoice).toMatchObject({ state: "VOID", voidReason: "Wrong wording", version: 2 });
    expect((await errOf(billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 2, reason: "Again" }))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(report(b.invoice.id, 100))).code).toBe("INVALID_TRANSITION");
    const re = await billing.reissueInvoice(db(), ctx(), b.booking.id, { reason: "Corrected wording" }, undefined, { now: at(120) });
    expect(re.invoice.id).not.toBe(b.invoice.id);
    expect(re.invoice).toMatchObject({ state: "ISSUED", totalPesewas: b.invoice.totalPesewas });
    expect(re.invoice.reference).not.toBe(b.invoice.reference);
    expect((await errOf(billing.reissueInvoice(db(), ctx(), b.booking.id, { reason: "Twice" }))).code).toBe("INVALID_TRANSITION");
    const old = (await q(`SELECT state, total_pesewas FROM invoice WHERE id = $1`, [b.invoice.id])).rows[0];
    expect(old).toMatchObject({ state: "VOID", total_pesewas: "1070" });
    const detail = await bookings.getBookingDetail(db(), ctx(), b.booking.id);
    expect(detail.invoices.map((i) => i.invoice.state)).toEqual(["ISSUED", "VOID"]);
    expect(detail.payment?.status).toBe("UNPAID");
  });

  it("an invoice with reported or verified payments cannot be voided until they are rejected or reversed", async () => {
    const b = await book();
    const one = await report(b.invoice.id, 500);
    expect((await errOf(billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "Try" }))).code).toBe("INVALID_TRANSITION");
    // the database enforces the same rule
    await expectPgError(q(`UPDATE invoice SET state = 'VOID', voided_at = now(), void_reason = 'SYNTHETIC' WHERE id = $1`, [b.invoice.id]), PG.integrity);
    const ver = await verify(newest(one).id);
    expect((await errOf(billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "Try" }))).code).toBe("INVALID_TRANSITION");
    await billing.reversePayment(db(), ctx(), newest(ver).id, { expectedVersion: 2, reason: "Funds returned by bank" });
    const done = await billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "Booking restructured" });
    expect(done.invoice.state).toBe("VOID");
  });
});

describe("recording payments", () => {
  it("records a REPORTED payment that never counts, with currency and amount checks", async () => {
    const b = await book();
    const r = await report(b.invoice.id, 400, { reference: " syn ref 1 " });
    const p = newest(r);
    expect(p).toMatchObject({ state: "REPORTED", amountPesewas: "400", currency: "GHS", verifiedBy: null, reference: " syn ref 1 ".trim() });
    expect((await q(`SELECT normalized_reference, reported_by FROM payment_record WHERE id = $1`, [p.id])).rows[0]).toMatchObject({ normalized_reference: "SYNREF1", reported_by: admin.id });
    expect(r.summary).toMatchObject({ status: "UNPAID", verifiedPesewas: "0", awaitingVerification: 1, outstandingPesewas: "1070" });
    expect((await errOf(report(b.invoice.id, 100, { currency: "USD" }))).fields).toHaveProperty("currency");
    for (const bad of [0, -5, 1.5, "x"]) expect((await errOf(report(b.invoice.id, bad as number))).code, String(bad)).toBe("VALIDATION_ERROR");
    expect((await errOf(report(b.invoice.id, 100, { reportedAt: new Date(Date.now() + 3_600_000).toISOString() }))).fields).toHaveProperty("reportedAt");
    expect((await errOf(report(b.invoice.id, 100, { method: "CARD" }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(report(randomUUID(), 100))).code).toBe("NOT_FOUND");
    expect((await errOf(report("not-a-uuid", 100))).code).toBe("NOT_FOUND");
  });

  it("rejects a duplicate method, provider and reference (normalised) with a typed error, and frees it after a rejection", async () => {
    const b = await book();
    const first = await report(b.invoice.id, 100, { reference: "Dup-Ref 9", provider: "Net One" });
    for (const variant of ["dup-ref 9", "DUP-REF9", " dup-ref   9 "]) {
      const e = await errOf(report(b.invoice.id, 100, { reference: variant, provider: " net  one" }));
      expect(e.code, variant).toBe("DUPLICATE_PAYMENT");
      expect(e.status).toBe(409);
    }
    // another method or provider is a different transfer
    await report(b.invoice.id, 100, { reference: "Dup-Ref 9", provider: "Net One", method: "BANK" });
    await report(b.invoice.id, 100, { reference: "Dup-Ref 9", provider: "Other Net" });
    expect(await count("payment_record WHERE invoice_id = '" + b.invoice.id + "'")).toBe(3);
    await billing.rejectPayment(db(), ctx(), newest(first).id, { expectedVersion: 1, reason: "Reference typo" });
    await report(b.invoice.id, 100, { reference: "Dup-Ref 9", provider: "Net One" });
  });

  it("concurrent duplicate reports record exactly one payment", async () => {
    const b = await book();
    const body = paymentBody(250, { reference: "RACE-1" });
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => billing.recordPayment(db(), ctx(), b.invoice.id, body)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect((r.reason as AdminError).code).toBe("DUPLICATE_PAYMENT");
    expect((await q(`SELECT count(*)::int AS n FROM payment_record WHERE invoice_id = $1`, [b.invoice.id])).rows[0].n).toBe(1);
  });

  it("a cancelled booking accepts no new payment report", async () => {
    const b = await book();
    await q(`INSERT INTO booking_cancellation (booking_id, reason, financial_handling, release_from, released_reservations, kept_reservations, cancelled_by) VALUES ($1, 'SYNTHETIC', 'NO_REFUND_DUE', '2031-01-01', 0, 0, $2)`, [b.booking.id, admin.id]);
    await q(`UPDATE booking SET status = 'CANCELLED', cancelled_at = now(), cancellation_effective_at = now(), cancellation_reason = 'SYNTHETIC' WHERE id = $1`, [b.booking.id]);
    expect((await errOf(report(b.invoice.id, 100))).code).toBe("INVALID_TRANSITION");
  });
});

describe("verification", () => {
  it("verifies a reported payment only with the explicit confirmation and evidence, never twice", async () => {
    const b = await book();
    const r = await report(b.invoice.id, 1070);
    const id = newest(r).id;
    expect((await errOf(billing.verifyPayment(db(), ctx(), id, { expectedVersion: 1, clearanceRef: "STATEMENT-1" }))).fields).toHaveProperty("confirmClearedFunds");
    expect((await errOf(billing.verifyPayment(db(), ctx(), id, verifyBody(1, { confirmClearedFunds: false })))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(billing.verifyPayment(db(), ctx(), id, verifyBody(1, { clearanceRef: "" })))).fields).toHaveProperty("clearanceRef");
    expect((await errOf(billing.verifyPayment(db(), ctx(), id, verifyBody(7)))).code).toBe("VERSION_CONFLICT");
    expect((await q(`SELECT state FROM payment_record WHERE id = $1`, [id])).rows[0].state).toBe("REPORTED");
    const done = await verify(id);
    expect(done.summary).toMatchObject({ status: "PAID", netPesewas: "1070", outstandingPesewas: "0", awaitingVerification: 0, overpaid: false });
    const p = newest(done);
    expect(p).toMatchObject({ state: "VERIFIED", verifiedBy: admin.id, clearanceRef: "SYNTHETIC-STATEMENT-LINE-7", version: 2 });
    // applying it twice is refused, with the current or a stale version
    expect((await errOf(verify(id, 2))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(verify(id, 1))).code).toBe("VERSION_CONFLICT");
    expect((await errOf(billing.rejectPayment(db(), ctx(), id, { expectedVersion: 2, reason: "Changed my mind" }))).code).toBe("INVALID_TRANSITION");
  });

  it("concurrent verifications apply once", async () => {
    const b = await book();
    const id = newest(await report(b.invoice.id, 500)).id;
    const results = await Promise.allSettled([1, 2, 3].map(() => verify(id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await q(`SELECT version FROM payment_record WHERE id = $1`, [id])).rows[0].version).toBe(2);
    expect((await q(`SELECT count(*)::int AS n FROM audit_event WHERE entity_id = $1 AND action = 'PAYMENT_VERIFIED'`, [id])).rows[0].n).toBe(1);
  });

  it("unverified, rejected and reversed payments never count towards the status", async () => {
    const b = await book();
    const a = newest(await report(b.invoice.id, 1070));
    const rej = newest(await report(b.invoice.id, 1070));
    const rev = newest(await report(b.invoice.id, 1070));
    let state = await billing.getInvoiceBilling(db(), ctx(), b.invoice.id);
    expect(state.summary).toMatchObject({ status: "UNPAID", awaitingVerification: 3 });
    await billing.rejectPayment(db(), ctx(), rej.id, { expectedVersion: 1, reason: "Not found on statement" });
    await verify(rev.id);
    state = await billing.reversePayment(db(), ctx(), rev.id, { expectedVersion: 2, reason: "Bank recalled the transfer" });
    expect(state.summary).toMatchObject({ status: "UNPAID", verifiedPesewas: "0", awaitingVerification: 1 });
    expect(state.payments.map((p) => p.state).sort()).toEqual(["REJECTED", "REPORTED", "REVERSED"]);
    expect(a.state).toBe("REPORTED");
  });

  it("derives PARTIAL then PAID from verified payments, flags overpayment and shows REFUNDED after full refunds", async () => {
    const b = await book();
    const p1 = newest(await report(b.invoice.id, 400));
    expect((await verify(p1.id)).summary).toMatchObject({ status: "PARTIAL", outstandingPesewas: "670" });
    const p2 = newest(await report(b.invoice.id, 670));
    expect((await verify(p2.id)).summary).toMatchObject({ status: "PAID", outstandingPesewas: "0", overpaid: false });
    const p3 = newest(await report(b.invoice.id, 30));
    const over = await verify(p3.id);
    expect(over.summary).toMatchObject({ status: "PAID", overpaid: true, overpaidByPesewas: "30" });
    const list = (await bookings.listBookings(db(), ctx(), { status: "CONFIRMED" })).find((x) => x.id === b.booking.id)!;
    expect(list).toMatchObject({ paymentStatus: "PAID", overpaid: true, invoice: { id: b.invoice.id } });
  });

  it("only an active verified ADMIN can use any billing method, checked before any data is read", async () => {
    const b = await book();
    const p = newest(await report(b.invoice.id, 100));
    const inactive = await makeStaff(database, { active: false });
    const revoked = await makeStaff(database);
    await deactivate(database, revoked.id);
    const unverified = await makeStaff(database, { verified: false });
    const before = await Promise.all(["payment_record", "payment_adjustment", "audit_event"].map(count));
    for (const who of [outsider, inactive, revoked, unverified, { id: "" }]) {
      const c = { userId: who.id };
      const calls = [
        () => billing.recordPayment(db(), c, b.invoice.id, paymentBody(5)),
        () => billing.verifyPayment(db(), c, p.id, verifyBody(1)),
        () => billing.rejectPayment(db(), c, p.id, { expectedVersion: 1, reason: "No" }),
        () => billing.reversePayment(db(), c, p.id, { expectedVersion: 1, reason: "No" }),
        () => billing.recordAdjustment(db(), c, b.invoice.id, { paymentId: p.id, expectedPaymentVersion: 1, kind: "REFUND", amountPesewas: 1, reason: "No" }),
        () => billing.voidInvoice(db(), c, b.invoice.id, { expectedVersion: 1, reason: "No" }),
        () => billing.reissueInvoice(db(), c, b.booking.id, { reason: "No" }),
        () => billing.getInvoiceBilling(db(), c, b.invoice.id),
        () => bookings.listBookings(db(), c, {}),
        () => bookings.getBookingDetail(db(), c, b.booking.id),
        // even malformed input reveals nothing before authorization
        () => billing.verifyPayment(db(), c, p.id, {}),
      ];
      for (const call of calls) expect((await errOf(call())).code).toBe("FORBIDDEN");
    }
    expect(await Promise.all(["payment_record", "payment_adjustment", "audit_event"].map(count))).toEqual(before);
  });
});

describe("maker-checker on payment verification (PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF)", () => {
  it("with the flag on the reporter cannot verify, another admin can; with it off the reporter can (default)", async () => {
    const checker = await makeStaff(database);
    const b = await book();
    const p = newest(await report(b.invoice.id, 500));
    const before = (await q(`SELECT state, version, verified_by FROM payment_record WHERE id = $1`, [p.id])).rows[0];
    const auditBefore = await count("audit_event");
    const e = await errOf(billing.verifyPayment(db(), ctx(), p.id, verifyBody(1), undefined, { requireDifferentVerifier: true }));
    expect(e.code).toBe("FORBIDDEN");
    expect((await q(`SELECT state, version, verified_by FROM payment_record WHERE id = $1`, [p.id])).rows[0]).toEqual(before);
    expect(await count("audit_event")).toBe(auditBefore);
    const ok = await billing.verifyPayment(db(), { userId: checker.id }, p.id, verifyBody(1), undefined, { requireDifferentVerifier: true });
    expect(ok.payments.find((x) => x.id === p.id)!.state).toBe("VERIFIED");
    const audit = (await q(`SELECT actor_id FROM audit_event WHERE entity_id = $1 AND action = 'PAYMENT_VERIFIED'`, [p.id])).rows;
    expect(audit).toEqual([{ actor_id: checker.id }]);
    // flag off: the same user may verify their own report
    const own = newest(await report(b.invoice.id, 100));
    const lenient = await billing.verifyPayment(db(), ctx(), own.id, verifyBody(1), undefined, { requireDifferentVerifier: false });
    expect(lenient.payments.find((x) => x.id === own.id)!.state).toBe("VERIFIED");
  });

  it("reads the flag from the environment when no override is given", async () => {
    const b = await book();
    const p = newest(await report(b.invoice.id, 200));
    process.env.PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF = "true";
    try {
      expect((await errOf(billing.verifyPayment(db(), ctx(), p.id, verifyBody(1)))).code).toBe("FORBIDDEN");
    } finally {
      delete process.env.PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF;
    }
    expect((await verify(p.id)).payments.find((x) => x.id === p.id)!.state).toBe("VERIFIED");
  });
});

describe("reversal, refunds and credits", () => {
  it("reverses a verified payment with a reason and keeps the row; a reversed or rejected payment is final", async () => {
    const b = await book();
    const p = newest(await report(b.invoice.id, 1070));
    expect((await errOf(billing.reversePayment(db(), ctx(), p.id, { expectedVersion: 1, reason: "Too early" }))).code).toBe("INVALID_TRANSITION");
    await verify(p.id);
    expect((await errOf(billing.reversePayment(db(), ctx(), p.id, { expectedVersion: 2, reason: "" }))).code).toBe("VALIDATION_ERROR");
    const r = await billing.reversePayment(db(), ctx(), p.id, { expectedVersion: 2, reason: "Bank recalled the transfer" });
    expect(newest(r)).toMatchObject({ state: "REVERSED", decisionReason: "Bank recalled the transfer", verifiedBy: admin.id, version: 3 });
    expect((await q(`SELECT reversed_by FROM payment_record WHERE id = $1`, [p.id])).rows[0].reversed_by).toBe(admin.id);
    expect((await errOf(verify(p.id, 3))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(billing.reversePayment(db(), ctx(), p.id, { expectedVersion: 3, reason: "Again" }))).code).toBe("INVALID_TRANSITION");
  });

  it("records refunds and credits as distinct linked records that reduce the net, and never exceed the verified net", async () => {
    const b = await book();
    const p1 = newest(await report(b.invoice.id, 1000));
    const v1 = await verify(p1.id);
    const p2 = newest(await report(b.invoice.id, 100));
    await verify(p2.id);
    const adj = (paymentId: string, v: number, extra: Record<string, unknown> = {}) =>
      billing.recordAdjustment(db(), ctx(), b.invoice.id, { paymentId, expectedPaymentVersion: v, kind: "REFUND", amountPesewas: 300, reason: "Booking shortened", ...extra });
    expect((await errOf(adj(p1.id, 99))).code).toBe("VERSION_CONFLICT");
    const first = await adj(p1.id, 2);
    expect(first.summary).toMatchObject({ status: "PARTIAL", verifiedPesewas: "1100", adjustedPesewas: "300", netPesewas: "800", outstandingPesewas: "270" });
    expect(first.adjustments[0]).toMatchObject({ kind: "REFUND", paymentRecordId: p1.id, amountPesewas: "300", reason: "Booking shortened", recordedBy: admin.id });
    expect(first.payments.find((p) => p.id === p1.id)!.adjustedPesewas).toBe("300");
    // per payment cap: 1000 - 300 = 700 left on the first payment
    const e = await errOf(adj(p1.id, 2, { amountPesewas: 701 }));
    expect(e.code).toBe("REFUND_EXCEEDS_NET");
    expect(e.fields?.amountPesewas).toContain("700");
    const credit = await adj(p1.id, 2, { kind: "CREDIT", amountPesewas: 700, externalRef: "CN-SYNTH-1" });
    expect(credit.summary).toMatchObject({ adjustedPesewas: "1000", netPesewas: "100" });
    expect((await errOf(adj(p1.id, 2, { amountPesewas: 1 }))).code).toBe("REFUND_EXCEEDS_NET");
    const last = await adj(p2.id, 2, { amountPesewas: 100 });
    expect(last.summary).toMatchObject({ status: "REFUNDED", netPesewas: "0", outstandingPesewas: "1070" });
    expect(v1.summary.status).toBe("PARTIAL");
    // a refunded payment cannot be reversed, and refunds against an unverified or foreign payment are refused
    expect((await errOf(billing.reversePayment(db(), ctx(), p1.id, { expectedVersion: 2, reason: "Late" }))).code).toBe("INVALID_TRANSITION");
    const other = await book();
    const rep = newest(await report(other.invoice.id, 50));
    expect((await errOf(billing.recordAdjustment(db(), ctx(), other.invoice.id, { paymentId: rep.id, expectedPaymentVersion: 1, kind: "REFUND", amountPesewas: 10, reason: "Not verified" }))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(billing.recordAdjustment(db(), ctx(), other.invoice.id, { paymentId: p1.id, expectedPaymentVersion: 2, kind: "REFUND", amountPesewas: 10, reason: "Foreign" }))).fields).toHaveProperty("paymentId");
    expect((await errOf(adj(p1.id, 2, { amountPesewas: 0 }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(adj(p1.id, 2, { reason: " " }))).code).toBe("VALIDATION_ERROR");
  });

  it("concurrent refunds never exceed the payment", async () => {
    const b = await book();
    const p = newest(await report(b.invoice.id, 500));
    await verify(p.id);
    const results = await Promise.allSettled(
      [1, 2, 3, 4].map(() => billing.recordAdjustment(db(), ctx(), b.invoice.id, { paymentId: p.id, expectedPaymentVersion: 2, kind: "REFUND", amountPesewas: 200, reason: "Concurrent" })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of results) if (r.status === "rejected") expect((r.reason as AdminError).code).toBe("REFUND_EXCEEDS_NET");
    expect((await q(`SELECT sum(amount_pesewas)::int AS n FROM payment_adjustment WHERE invoice_id = $1`, [b.invoice.id])).rows[0].n).toBe(400);
  });
});

describe("audit rows are PII-free", () => {
  it("carry ids, codes, amounts and a reference fingerprint, never the reference, evidence, reasons or names", async () => {
    const b = await book();
    const reference = "SECRETREF-9988-7766";
    const p = newest(await report(b.invoice.id, 700, { reference, provider: "Private Bank Name" }));
    await billing.verifyPayment(db(), ctx(), p.id, verifyBody(1, { clearanceRef: "PRIVATE-EVIDENCE-TEXT-42" }));
    await billing.recordAdjustment(db(), ctx(), b.invoice.id, { paymentId: p.id, expectedPaymentVersion: 2, kind: "CREDIT", amountPesewas: 10, reason: "Private refund reason words", externalRef: "PRIVATE-CN-1" });
    await billing.reversePayment(db(), ctx(), (await report(b.invoice.id, 5)).payments[1]!.id, { expectedVersion: 1, reason: "x" }).catch(() => undefined);
    const rows = (await q(`SELECT action, metadata FROM audit_event WHERE metadata->>'invoiceId' = $1 OR entity_id = $1`, [b.invoice.id])).rows;
    const actions = rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["INVOICE_ISSUED", "PAYMENT_REPORTED", "PAYMENT_VERIFIED", "PAYMENT_CREDIT_RECORDED"]));
    const text = JSON.stringify(rows);
    for (const secret of ["SECRETREF", "9988", "Private", "PRIVATE", "SYNTHETIC", "@", admin.id.length ? "example.test" : ""]) if (secret) expect(text, secret).not.toContain(secret);
    const reported = rows.find((r) => r.action === "PAYMENT_REPORTED")!;
    expect(reported.metadata).toMatchObject({ amountPesewas: "700", method: "MOMO", referenceTail: "***7766" });
    expect(reported.metadata.referenceHash).toMatch(/^[0-9a-f]{12}$/);
  });
});
