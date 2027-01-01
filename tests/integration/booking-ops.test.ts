import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminError } from "../../src/modules/admin/errors";
import * as billing from "../../src/modules/billing/service";
import * as incidents from "../../src/modules/bookings/incidents";
import * as ops from "../../src/modules/bookings/operations";
import * as bookings from "../../src/modules/bookings/service";
import * as quotes from "../../src/modules/quotes/service";
import * as res from "../../src/modules/reservations/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { confirmedBooking, NOW, paymentBody, verifyBody } from "./helpers/billing";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertOrganization } from "./helpers/release-b";

/**
 * B5 part 2: booking state machine, scheduling gates, activation, completion, cancellation with range splitting, incidents.
 * Dates: the booking runs 2030-12-20 to 2030-12-30 (exclusive). Eligibility approvals are valid through 2030-12-31.
 */
let database: TestDatabase;
let admin: TestStaff;
let outsider: TestStaff;
let orgId: string;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const N = (iso: string) => ({ now: new Date(iso) });
const T_BEFORE = "2030-12-10T10:00:00Z";
const T_MID = "2030-12-24T10:00:00Z";
const T_END = "2030-12-30T10:00:00Z";
const LINE = { startDate: "2030-12-20", endDate: "2030-12-30" };

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected AdminError");
};
const blockedCodes = async (p: Promise<unknown>) => {
  const e = await errOf(p);
  expect(e.code).toBe("TRANSITION_BLOCKED");
  return Object.keys(e.fields ?? {}).sort();
};
const ver = async (id: string) => (await q(`SELECT version FROM booking WHERE id = $1`, [id])).rows[0].version as number;
const status = async (id: string) => (await q(`SELECT status FROM booking WHERE id = $1`, [id])).rows[0].status as string;
type Booked = Awaited<ReturnType<typeof confirmedBooking>>;
const book = (line: Record<string, unknown> = LINE): Promise<Booked> => confirmedBooking(database, admin.id, orgId, undefined, line);

/** Reports and verifies a payment through the real services. Returns the payment id and its version after verification. */
async function pay(b: Booked, amount: number | bigint = b.total) {
  const r = await billing.recordPayment(db(), ctx(), b.invoice.id, paymentBody(amount.toString()));
  const p = r.payments[r.payments.length - 1]!;
  const v = await billing.verifyPayment(db(), ctx(), p.id, verifyBody(p.version));
  return { id: p.id, version: v.payments.find((x) => x.id === p.id)!.version };
}
const schedule = async (b: Booked, now = T_BEFORE) =>
  ops.recordSchedule(db(), ctx(), b.booking.id, { expectedVersion: await ver(b.booking.id), operatingWindow: "SYNTHETIC 06:00 to 22:00", deviceReference: "SYNTHETIC device ref" }, {}, N(now));
const creative = async (b: Booked, now = T_BEFORE) =>
  ops.recordGateRecord(db(), ctx(), b.booking.id, "CREATIVE_APPROVED", { expectedVersion: await ver(b.booking.id), reason: "SYNTHETIC approval seen offline" }, {}, N(now));
const go = async (b: Booked, body: Record<string, unknown>, now: string, key?: string) =>
  ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: await ver(b.booking.id), ...body }, { idempotencyKey: key }, N(now));
const ACTIVATE = { target: "LIVE", activatedAt: "2030-12-24T08:00:00Z", evidenceNote: "SYNTHETIC site visit confirmed the wall is up" };

/** Paid, schedule recorded, creative recorded, then SCHEDULED. */
async function scheduled(line: Record<string, unknown> = LINE) {
  const b = await book(line);
  await pay(b);
  await schedule(b);
  await creative(b);
  await go(b, { target: "SCHEDULED" }, T_BEFORE);
  return b;
}
async function live(line: Record<string, unknown> = LINE) {
  const b = await scheduled(line);
  await go(b, ACTIVATE, T_MID);
  return b;
}

const SIDE_TABLES = ["booking_schedule", "booking_gate_record", "booking_activation", "booking_cancellation", "audit_event", "reservation", "incident", "payment_record", "idempotency"];
const snap = async (bookingId: string) => ({
  counts: await Promise.all(SIDE_TABLES.map(async (t) => (await q(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n)),
  booking: (await q(`SELECT status, version, cancelled_at FROM booking WHERE id = $1`, [bookingId])).rows[0],
});

async function holdRange(placementId: string, startDate: string, endDate: string) {
  const lines = [{ placementId, format: "WALL", startDate, endDate, quantity: 1, unitRatePesewas: 1000, mediaPesewas: 1000, productionPesewas: 0, discountPesewas: 0, taxPesewas: 0 }];
  const d = await quotes.createQuote(db(), ctx(), { organizationId: orgId, validUntil: "2030-07-01T00:00:00Z", lines }, "req_test", { now: NOW });
  const sent = await quotes.sendQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version }, "req_test", { now: NOW });
  return res.holdQuote(db(), ctx(), sent.quote.id, { expectedVersion: sent.quote.version }, {}, { now: NOW });
}

beforeAll(async () => {
  database = await createMigratedDatabase();
  admin = await makeStaff(database);
  outsider = await makeStaff(database, { asStaff: false });
  orgId = await insertOrganization(database.pool);
});
afterAll(async () => {
  await database.drop();
});

describe("scheduling gates", () => {
  it("a partial verified payment blocks SCHEDULED and a rejected command writes nothing", async () => {
    const b = await book();
    await pay(b, 500);
    await schedule(b);
    await creative(b);
    const before = await snap(b.booking.id);
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["PAYMENT_NOT_PAID"]);
    expect(await snap(b.booking.id)).toEqual(before);
    const [row] = (await ops.getBookingOperations(db(), ctx(), b.booking.id, N(T_BEFORE))).transitions;
    expect(row).toMatchObject({ target: "SCHEDULED", blockers: [{ code: "PAYMENT_NOT_PAID" }] });
  });

  it("full verified payment without an approved creative still blocks, and the port says why", async () => {
    const b = await book();
    await pay(b);
    await schedule(b);
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["CREATIVE_NOT_APPROVED"]);
    const view = await ops.getBookingOperations(db(), ctx(), b.booking.id, N(T_BEFORE));
    expect(view.creative).toMatchObject({ approved: false, source: "NONE" });
    expect(view.creative.message).toMatch(/not yet available/);
  });

  it("a missing schedule readiness record blocks", async () => {
    const b = await book();
    await pay(b);
    await creative(b);
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["SCHEDULE_NOT_RECORDED"]);
  });

  it("reported, rejected and reversed payments never count, and every blocker is listed at once", async () => {
    const b = await book();
    const r = await billing.recordPayment(db(), ctx(), b.invoice.id, paymentBody(b.total.toString()));
    const p = r.payments[0]!;
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["CREATIVE_NOT_APPROVED", "PAYMENT_NOT_PAID", "SCHEDULE_NOT_RECORDED"]);
    await billing.rejectPayment(db(), ctx(), p.id, { expectedVersion: p.version, reason: "Funds not seen" });
    await schedule(b);
    await creative(b);
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["PAYMENT_NOT_PAID"]);
    const second = await pay(b);
    await billing.reversePayment(db(), ctx(), second.id, { expectedVersion: second.version, reason: "Bank recalled the transfer" });
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["PAYMENT_NOT_PAID"]);
  });

  it("a VOID or missing invoice is not paid", async () => {
    const b = await book();
    await schedule(b);
    await creative(b);
    await billing.voidInvoice(db(), ctx(), b.invoice.id, { expectedVersion: 1, reason: "Issued in error" });
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["INVOICE_VOID"]);
    await billing.reissueInvoice(db(), ctx(), b.booking.id, { reason: "Corrected wording" });
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["PAYMENT_NOT_PAID"]);
    // No invoice at all (a booking confirmed before B5 that has not been backfilled).
    const c = await book();
    await schedule(c);
    await creative(c);
    await q(`ALTER TABLE invoice DISABLE TRIGGER USER`);
    try {
      await q(`DELETE FROM invoice WHERE id = $1`, [c.invoice.id]);
    } finally {
      await q(`ALTER TABLE invoice ENABLE TRIGGER USER`);
    }
    expect(await blockedCodes(go(c, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["INVOICE_MISSING"]);
  });

  it("schedules when everything holds, bumps the version and audits without free text", async () => {
    const b = await book();
    await pay(b);
    await schedule(b);
    const c = await creative(b);
    expect(c.data.creative).toMatchObject({ approved: true, source: "MANUAL_RECORD" });
    const before = await ver(b.booking.id);
    const done = await go(b, { target: "SCHEDULED" }, T_BEFORE);
    expect(done.data).toMatchObject({ status: "SCHEDULED", version: before + 1, blocked: false });
    expect(done.data.transitions.map((t) => t.target)).toEqual(["LIVE", "CANCELLED"]);
    const audit = (await q(`SELECT action, metadata FROM audit_event WHERE entity_id = $1 ORDER BY occurred_at, id`, [b.booking.id])).rows;
    expect(audit.map((a) => a.action)).toEqual(["BOOKING_CONFIRMED", "BOOKING_SCHEDULE_RECORDED", "BOOKING_CREATIVE_MANUAL_RECORDED", "BOOKING_SCHEDULED"]);
    const text = JSON.stringify(audit);
    for (const secret of ["SYNTHETIC approval seen offline", "SYNTHETIC device ref", "SYNTHETIC 06:00"]) expect(text).not.toContain(secret);
  });

  it("the manual creative record and the schedule need a reason or text, and are refused on final bookings", async () => {
    const b = await book();
    expect((await errOf(ops.recordGateRecord(db(), ctx(), b.booking.id, "CREATIVE_APPROVED", { expectedVersion: await ver(b.booking.id), reason: "  " }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(ops.recordSchedule(db(), ctx(), b.booking.id, { expectedVersion: await ver(b.booking.id), operatingWindow: "", deviceReference: "x" }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(ops.recordGateRecord(db(), ctx(), b.booking.id, "CREATIVE_APPROVED", { expectedVersion: 99, reason: "ok" }))).code).toBe("VERSION_CONFLICT");
    await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: true }, T_BEFORE);
    expect((await errOf(creative(b))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(schedule(b))).code).toBe("INVALID_TRANSITION");
  });

  it("approval expiry blocks new commitments and re-checks eligibility at the moment of the move", async () => {
    const b = await book({ startDate: "2030-12-28", endDate: "2031-01-05" });
    await pay(b);
    await schedule(b);
    await creative(b);
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, "2031-01-02T10:00:00Z"))).toEqual(["PLACEMENT_NOT_ELIGIBLE"]);
    await go(b, { target: "SCHEDULED" }, "2030-12-27T10:00:00Z");
    expect(await blockedCodes(go(b, { ...ACTIVATE, activatedAt: "2031-01-02T08:00:00Z" }, "2031-01-02T10:00:00Z"))).toEqual(["PLACEMENT_NOT_ELIGIBLE"]);
    expect(await status(b.booking.id)).toBe("SCHEDULED");
  });
});

describe("activation (LIVE)", () => {
  it("goes LIVE only through the explicit activation command, never by date", async () => {
    const b = await scheduled();
    expect((await errOf(go(b, { target: "LIVE" }, T_MID))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(go(b, { target: "LIVE", activatedAt: "2030-12-24T08:00:00Z", evidenceNote: "  " }, T_MID))).code).toBe("VALIDATION_ERROR");
    expect(await status(b.booking.id)).toBe("SCHEDULED");
    expect(await q(`SELECT 1 FROM booking_activation WHERE booking_id = $1`, [b.booking.id]).then((r) => r.rowCount)).toBe(0);
    // The database refuses LIVE without the activation record, whoever asks.
    await expectPgError(q(`UPDATE booking SET status = 'LIVE' WHERE id = $1`, [b.booking.id]), PG.integrity);
    const done = await go(b, ACTIVATE, T_MID);
    expect(done.data).toMatchObject({ status: "LIVE", blocked: false });
    expect(done.data.activation).toMatchObject({ confirmedBy: admin.id, evidenceNote: ACTIVATE.evidenceNote });
    expect(new Date(done.data.activation!.activatedAt).toISOString()).toBe("2030-12-24T08:00:00.000Z");
    const audit = JSON.stringify((await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'BOOKING_ACTIVATED'`, [b.booking.id])).rows);
    expect(audit).not.toContain("SYNTHETIC site visit");
  });

  it("is only allowed inside the contracted dates", async () => {
    const b = await scheduled();
    expect(await blockedCodes(go(b, ACTIVATE, "2030-12-10T10:00:00Z"))).toEqual(["START_DATE_NOT_REACHED"]);
    expect(await blockedCodes(go(b, ACTIVATE, "2030-12-30T00:00:00Z"))).toEqual(["END_DATE_PASSED"]);
    for (const activatedAt of ["2030-12-19T23:59:00Z", "2030-12-30T00:00:00Z", "2030-12-24T11:00:00Z"]) {
      expect((await errOf(go(b, { ...ACTIVATE, activatedAt }, T_MID))).fields).toHaveProperty("activatedAt");
    }
    expect(await status(b.booking.id)).toBe("SCHEDULED");
    await go(b, { ...ACTIVATE, activatedAt: "2030-12-20T00:00:00Z" }, T_MID);
    expect(await status(b.booking.id)).toBe("LIVE");
  });

  it("a payment reversed after scheduling surfaces as a blocker and prevents going LIVE", async () => {
    const b = await book();
    const p = await pay(b);
    await schedule(b);
    await creative(b);
    await go(b, { target: "SCHEDULED" }, T_BEFORE);
    await billing.reversePayment(db(), ctx(), p.id, { expectedVersion: p.version, reason: "Bank recalled the transfer" });
    const view = await ops.getBookingOperations(db(), ctx(), b.booking.id, N(T_MID));
    expect(view.status).toBe("SCHEDULED");
    expect(view.transitions.find((t) => t.target === "LIVE")!.blockers.map((x) => x.code)).toEqual(["PAYMENT_NOT_PAID"]);
    const before = await snap(b.booking.id);
    expect(await blockedCodes(go(b, ACTIVATE, T_MID))).toEqual(["PAYMENT_NOT_PAID"]);
    expect(await snap(b.booking.id)).toEqual(before);
  });
});

describe("completion", () => {
  it("is blocked before the end date, then without the report gate, then allowed with an audited exception", async () => {
    const b = await live();
    expect(await blockedCodes(go(b, { target: "COMPLETED" }, "2030-12-29T23:59:00Z"))).toEqual(["END_DATE_NOT_PASSED", "REPORT_EVIDENCE_NOT_APPROVED"]);
    expect(await blockedCodes(go(b, { target: "COMPLETED" }, T_END))).toEqual(["REPORT_EVIDENCE_NOT_APPROVED"]);
    expect((await errOf(ops.recordGateRecord(db(), ctx(), b.booking.id, "REPORT_EVIDENCE", { expectedVersion: await ver(b.booking.id), reason: "" }))).code).toBe("VALIDATION_ERROR");
    const ex = await ops.recordGateRecord(db(), ctx(), b.booking.id, "REPORT_EVIDENCE", { expectedVersion: await ver(b.booking.id), reason: "SYNTHETIC: reporting module not available yet" }, {}, N(T_END));
    expect(ex.data.reportEvidence).toMatchObject({ approved: true, source: "EXCEPTION" });
    expect(await blockedCodes(go(b, { target: "COMPLETED" }, "2030-12-29T23:59:00Z"))).toEqual(["END_DATE_NOT_PASSED"]);
    const done = await go(b, { target: "COMPLETED" }, T_END);
    expect(done.data.status).toBe("COMPLETED");
    expect(done.data.transitions).toEqual([]);
    const actions = (await q(`SELECT action FROM audit_event WHERE entity_id = $1 ORDER BY occurred_at, id`, [b.booking.id])).rows.map((r) => r.action);
    expect(actions).toContain("BOOKING_REPORT_EXCEPTION_RECORDED");
    expect(actions[actions.length - 1]).toBe("BOOKING_COMPLETED");
  });

  it("completion does not depend on payment or creative status", async () => {
    const b = await live();
    await ops.recordGateRecord(db(), ctx(), b.booking.id, "REPORT_EVIDENCE", { expectedVersion: await ver(b.booking.id), reason: "SYNTHETIC exception" });
    expect((await go(b, { target: "COMPLETED" }, "2030-12-31T10:00:00Z")).data.status).toBe("COMPLETED");
  });
});

describe("invalid transitions, stale versions and idempotency", () => {
  it("rejects every illegal move with a typed error and no side effects", async () => {
    const b = await book();
    const attempts: Array<[string, Record<string, unknown>]> = [
      ["LIVE", ACTIVATE],
      ["COMPLETED", { target: "COMPLETED" }],
    ];
    for (const [, body] of attempts) {
      const before = await snap(b.booking.id);
      expect((await errOf(go(b, body, T_MID))).code).toBe("INVALID_TRANSITION");
      expect(await snap(b.booking.id)).toEqual(before);
    }
    const c = await live();
    for (const body of [{ target: "SCHEDULED" }, ACTIVATE]) {
      const before = await snap(c.booking.id);
      expect((await errOf(go(c, body, T_MID))).code).toBe("INVALID_TRANSITION");
      expect(await snap(c.booking.id)).toEqual(before);
    }
    const bogus = await errOf(go(c, { target: "CONFIRMED" }, T_MID));
    expect(bogus.code).toBe("VALIDATION_ERROR");
    expect((await errOf(ops.transitionBooking(db(), ctx(), "00000000-0000-4000-8000-000000000000", { expectedVersion: 1, target: "SCHEDULED" }))).code).toBe("NOT_FOUND");
    expect((await errOf(ops.transitionBooking(db(), ctx(), "not-a-uuid", { expectedVersion: 1, target: "SCHEDULED" }))).code).toBe("NOT_FOUND");
  });

  it("a stale expectedVersion is a 409 with no side effects, including after another command changed the booking", async () => {
    const b = await book();
    const stale = await ver(b.booking.id);
    await creative(b);
    const before = await snap(b.booking.id);
    for (const call of [
      () => ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: stale, target: "SCHEDULED" }, {}, N(T_BEFORE)),
      () => ops.recordSchedule(db(), ctx(), b.booking.id, { expectedVersion: stale, operatingWindow: "x", deviceReference: "y" }, {}, N(T_BEFORE)),
      () => ops.recordGateRecord(db(), ctx(), b.booking.id, "CREATIVE_APPROVED", { expectedVersion: stale, reason: "x" }, {}, N(T_BEFORE)),
      () => ops.cancelBooking(db(), ctx(), b.booking.id, { expectedVersion: stale, reason: "x", financialHandling: "NO_REFUND_DUE" }, {}, N(T_BEFORE)),
    ]) {
      expect((await errOf(call())).code).toBe("VERSION_CONFLICT");
    }
    expect(await snap(b.booking.id)).toEqual(before);
  });

  it("an Idempotency-Key replays the first response and does the work once; a different body under the same key conflicts", async () => {
    const b = await book();
    await pay(b);
    await schedule(b);
    await creative(b);
    const v = await ver(b.booking.id);
    const key = "idem-booking-1";
    const first = await ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: v, target: "SCHEDULED" }, { idempotencyKey: key }, N(T_BEFORE));
    const again = await ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: v, target: "SCHEDULED" }, { idempotencyKey: key }, N(T_BEFORE));
    expect(first.replayed).toBe(false);
    expect(again.replayed).toBe(true);
    expect(again.data).toEqual(JSON.parse(JSON.stringify(first.data)));
    expect(await ver(b.booking.id)).toBe(v + 1);
    expect((await q(`SELECT count(*)::int AS n FROM audit_event WHERE entity_id = $1 AND action = 'BOOKING_SCHEDULED'`, [b.booking.id])).rows[0].n).toBe(1);
    const other = await errOf(ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: v, target: "COMPLETED" }, { idempotencyKey: key }, N(T_BEFORE)));
    expect(other.code).toBe("IDEMPOTENCY_CONFLICT");
    expect((await errOf(ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: v + 1, target: "COMPLETED" }, { idempotencyKey: "short" }, N(T_BEFORE)))).code).toBe("VALIDATION_ERROR");
  });

  it("two concurrent identical transitions move the booking once", async () => {
    const b = await book();
    await pay(b);
    await schedule(b);
    await creative(b);
    const v = await ver(b.booking.id);
    const results = await Promise.allSettled([1, 2, 3].map(() => ops.transitionBooking(db(), ctx(), b.booking.id, { expectedVersion: v, target: "SCHEDULED" }, {}, N(T_BEFORE))));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect((r.reason as AdminError).code).toBe("VERSION_CONFLICT");
    expect(await ver(b.booking.id)).toBe(v + 1);
  });
});

describe("database state machine and records", () => {
  it("refuses illegal booking status moves, and records are append-only", async () => {
    const b = await live();
    await expectPgError(q(`UPDATE booking SET status = 'CONFIRMED' WHERE id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`UPDATE booking SET status = 'SCHEDULED' WHERE id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`UPDATE booking_activation SET evidence_note = 'edited' WHERE booking_id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM booking_activation WHERE booking_id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`UPDATE booking_gate_record SET reason = 'edited' WHERE booking_id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM booking_gate_record WHERE booking_id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM booking_schedule WHERE booking_id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`UPDATE booking_schedule SET booking_id = $2 WHERE booking_id = $1`, [b.booking.id, (await book()).booking.id]), PG.integrity);
    await expectPgError(q(`INSERT INTO booking_gate_record (booking_id, gate, kind, reason, recorded_by) VALUES ($1, 'CREATIVE_APPROVED', 'EXCEPTION', 'x', $2)`, [b.booking.id, admin.id]), PG.check, "booking_gate_record_pair_check");
    await expectPgError(q(`INSERT INTO booking_gate_record (booking_id, gate, kind, reason, recorded_by) VALUES ($1, 'CREATIVE_APPROVED', 'MANUAL_RECORD', '  ', $2)`, [b.booking.id, admin.id]), PG.check, "booking_gate_record_reason_check");
    await expectPgError(q(`UPDATE booking SET status = 'CANCELLED', cancelled_at = now(), cancellation_effective_at = now(), cancellation_reason = 'x' WHERE id = $1`, [b.booking.id]), PG.integrity);
    await expectPgError(q(`INSERT INTO booking_cancellation (booking_id, reason, financial_handling, amount_pesewas, release_from, released_reservations, kept_reservations, cancelled_by) VALUES ($1, 'x', 'NO_REFUND_DUE', 5, '2030-12-25', 0, 0, $2)`, [b.booking.id, admin.id]), PG.check, "booking_cancellation_amount_check");
    await expectPgError(q(`INSERT INTO booking_cancellation (booking_id, reason, financial_handling, release_from, released_reservations, kept_reservations, cancelled_by) VALUES ($1, 'x', 'CREDIT', '2030-12-25', 0, 0, $2)`, [b.booking.id, admin.id]), PG.check, "booking_cancellation_amount_check");
  });

  it("final bookings never move again", async () => {
    const b = await book();
    await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: true }, T_BEFORE);
    // The cancellation CHECK reports first for most of these (the state machine trigger runs after the CHECKs); either way the move is refused.
    for (const to of ["CONFIRMED", "SCHEDULED", "LIVE", "COMPLETED"]) await expectPgError(q(`UPDATE booking SET status = '${to}' WHERE id = $1`, [b.booking.id]), [PG.integrity, PG.check]);
    await expectPgError(q(`UPDATE booking SET status = 'COMPLETED', cancelled_at = NULL, cancellation_effective_at = NULL, cancellation_reason = NULL WHERE id = $1`, [b.booking.id]), PG.integrity);
    expect((await errOf(go(b, { target: "CANCELLED", reason: "again", financialHandling: "NO_REFUND_DUE" }, T_BEFORE))).code).toBe("INVALID_TRANSITION");
  });
});

describe("cancellation", () => {
  const reservations = async (bookingId: string) =>
    (
      await q(
        `SELECT r.state, r.start_date::text AS s, r.end_date::text AS e FROM reservation r JOIN booking_line bl ON bl.id = r.booking_line_id WHERE bl.booking_id = $1 ORDER BY r.start_date, r.state`,
        [bookingId],
      )
    ).rows;

  it("splits a running booking: elapsed dates stay committed, future dates are released, history is kept, and released dates can be held again", async () => {
    const b = await live();
    expect(await reservations(b.booking.id)).toEqual([{ state: "COMMITTED", s: "2030-12-20", e: "2030-12-30" }]);
    const done = await go(b, { target: "CANCELLED", reason: "SYNTHETIC client withdrew", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: true }, T_MID);
    expect(done.data.status).toBe("CANCELLED");
    expect(done.data.cancellation).toMatchObject({ financialHandling: "NO_REFUND_DUE", amountPesewas: null, releaseFrom: "2030-12-25", releasedReservations: 1, keptReservations: 1 });
    expect(await reservations(b.booking.id)).toEqual([
      { state: "COMMITTED", s: "2030-12-20", e: "2030-12-25" },
      { state: "RELEASED", s: "2030-12-25", e: "2030-12-30" },
    ]);
    // Past dates are not free: a hold over them fails. Future dates are free for another quote.
    expect((await errOf(holdRange(b.placementId, "2030-12-22", "2030-12-24"))).code).toBe("AVAILABILITY_CONFLICT");
    expect((await errOf(holdRange(b.placementId, "2030-12-24", "2030-12-26"))).code).toBe("AVAILABILITY_CONFLICT");
    const held = await holdRange(b.placementId, "2030-12-25", "2030-12-30");
    expect(held.data.quote.status).toBe("SENT");
    const row = (await q(`SELECT status, cancelled_at, cancellation_reason FROM booking WHERE id = $1`, [b.booking.id])).rows[0];
    expect(row).toMatchObject({ status: "CANCELLED", cancellation_reason: "SYNTHETIC client withdrew" });
    expect(row.cancelled_at).not.toBeNull();
  });

  it("before the start everything is released; once the booking has ended nothing is", async () => {
    const early = await scheduled();
    await go(early, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: true }, T_BEFORE);
    expect(await reservations(early.booking.id)).toEqual([{ state: "RELEASED", s: "2030-12-20", e: "2030-12-30" }]);
    await holdRange(early.placementId, "2030-12-20", "2030-12-30");

    const late = await live();
    const done = await go(late, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: true }, "2030-12-29T10:00:00Z");
    expect(done.data.cancellation).toMatchObject({ releaseFrom: "2030-12-30", releasedReservations: 0, keptReservations: 1 });
    expect(await reservations(late.booking.id)).toEqual([{ state: "COMMITTED", s: "2030-12-20", e: "2030-12-30" }]);
    expect((await errOf(holdRange(late.placementId, "2030-12-29", "2030-12-30"))).code).toBe("AVAILABILITY_CONFLICT");
  });

  it("the financial handling is explicit and checked against the verified net", async () => {
    const b = await book();
    await pay(b);
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ financialHandling: "NO_REFUND_DUE", amountPesewas: 100 }, "amountPesewas"],
      [{ financialHandling: "REFUND_REQUIRED" }, "amountPesewas"],
      [{ financialHandling: "CREDIT", amountPesewas: 0 }, "amountPesewas"],
      [{ financialHandling: "REFUND_REQUIRED", amountPesewas: (b.total + 1n).toString() }, "amountPesewas"],
      [{ financialHandling: "MAYBE" }, "financialHandling"],
      [{}, "financialHandling"],
    ];
    const before = await snap(b.booking.id);
    for (const [extra, field] of bad) {
      const e = await errOf(go(b, { target: "CANCELLED", reason: "SYNTHETIC", ...extra }, T_BEFORE));
      expect(e.code).toBe("VALIDATION_ERROR");
      expect(e.fields).toHaveProperty(field);
    }
    expect((await errOf(go(b, { target: "CANCELLED", reason: " ", financialHandling: "NO_REFUND_DUE" }, T_BEFORE))).code).toBe("VALIDATION_ERROR");
    expect(await snap(b.booking.id)).toEqual(before);
    const done = await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "REFUND_REQUIRED", amountPesewas: (b.total - 70n).toString() }, T_BEFORE);
    expect(done.data.cancellation).toMatchObject({ financialHandling: "REFUND_REQUIRED", amountPesewas: (b.total - 70n).toString() });
    const audit = (await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'BOOKING_CANCELLED'`, [b.booking.id])).rows[0].metadata;
    expect(audit).toMatchObject({ financialHandling: "REFUND_REQUIRED", amountPesewas: (b.total - 70n).toString(), reasonGiven: true });
    expect(JSON.stringify(audit)).not.toContain("SYNTHETIC");
  });

  it("a declared refund or credit stays an OUTSTANDING reminder until recorded adjustments equal it; nothing is blocked", async () => {
    const b = await book();
    const p = await pay(b, 1000);
    const done = await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "REFUND_REQUIRED", amountPesewas: "600" }, T_BEFORE);
    const track = async () => (await ops.getBookingOperations(db(), ctx(), b.booking.id, N(T_BEFORE))).cancellation!.refundTracking;
    expect(done.data.cancellation!.refundTracking).toEqual({ kind: "REFUND", declaredPesewas: "600", recordedPesewas: "0", outstandingPesewas: "600", state: "OUTSTANDING" });
    const adj = (kind: "REFUND" | "CREDIT", amount: number, v: number) => billing.recordAdjustment(db(), ctx(), b.invoice.id, { paymentId: p.id, expectedPaymentVersion: v, kind, amountPesewas: amount, reason: "SYNTHETIC" });
    await adj("REFUND", 250, p.version);
    expect(await track()).toEqual({ kind: "REFUND", declaredPesewas: "600", recordedPesewas: "250", outstandingPesewas: "350", state: "OUTSTANDING" });
    // a CREDIT does not satisfy a declared REFUND
    await adj("CREDIT", 350, p.version);
    expect((await track())!.state).toBe("OUTSTANDING");
    await adj("REFUND", 350, p.version);
    expect(await track()).toEqual({ kind: "REFUND", declaredPesewas: "600", recordedPesewas: "600", outstandingPesewas: "0", state: "SETTLED" });
    await adj("REFUND", 50, p.version);
    expect(await track()).toMatchObject({ recordedPesewas: "650", outstandingPesewas: "0", state: "EXCEEDS" });
  });

  it("NO_REFUND_DUE cancellations have no refund reminder", async () => {
    const b = await book();
    const done = await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE" }, T_BEFORE);
    expect(done.data.cancellation!.refundTracking).toBeNull();
  });

  it("NO_REFUND_DUE while verified funds are held needs an explicit acknowledgement, which is audited with the retained net", async () => {
    const b = await book();
    await pay(b, 500);
    const before = await snap(b.booking.id);
    const e = await errOf(go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE" }, T_BEFORE));
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.fields).toHaveProperty("retainFundsAcknowledged");
    expect((await errOf(go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: false }, T_BEFORE))).code).toBe("VALIDATION_ERROR");
    expect(await snap(b.booking.id)).toEqual(before);
    await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE", retainFundsAcknowledged: true }, T_BEFORE);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE entity_id = $1 AND action = 'BOOKING_CANCELLED'`, [b.booking.id])).rows[0].metadata;
    expect(audit).toMatchObject({ retainedNetPesewas: "500", retainAcknowledged: true });
  });

  it("an unpaid booking cancels with NO_REFUND_DUE without any acknowledgement", async () => {
    const b = await book();
    await go(b, { target: "CANCELLED", reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE" }, T_BEFORE);
    expect(await status(b.booking.id)).toBe("CANCELLED");
  });

  it("cancellation and a concurrent payment report serialize on the invoice lock: no REPORTED payment is left on a cancelled booking", async () => {
    for (let i = 0; i < 5; i++) {
      const b = await book();
      const v = await ver(b.booking.id);
      const results = await Promise.allSettled([
        ops.cancelBooking(db(), ctx(), b.booking.id, { expectedVersion: v, reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE" }, {}, N(T_BEFORE)),
        billing.recordPayment(db(), ctx(), b.invoice.id, paymentBody(5, { reference: `RACE-CX-${i}` })),
      ]);
      expect(results[0].status).toBe("fulfilled");
      const paid = (await q(`SELECT count(*)::int AS n FROM payment_record WHERE invoice_id = $1`, [b.invoice.id])).rows[0].n as number;
      if (results[1].status === "fulfilled") {
        // The report won the lock first. The cancellation then saw it, but an unverified report is not held funds, so the cancel stands and the report predates it.
        expect(paid).toBe(1);
      } else {
        expect((results[1].reason as AdminError).code).toBe("INVALID_TRANSITION");
        expect(paid).toBe(0);
      }
    }
  });

  it("a payment reported before the cancel cannot be verified afterwards, but can still be rejected", async () => {
    const b = await book();
    const r = await billing.recordPayment(db(), ctx(), b.invoice.id, paymentBody(500));
    const p = r.payments[r.payments.length - 1]!;
    await ops.cancelBooking(db(), ctx(), b.booking.id, { expectedVersion: await ver(b.booking.id), reason: "SYNTHETIC", financialHandling: "NO_REFUND_DUE" }, {}, N(T_BEFORE));
    expect((await errOf(billing.verifyPayment(db(), ctx(), p.id, verifyBody(p.version)))).code).toBe("INVALID_TRANSITION");
    const state = async () => (await q(`SELECT state FROM payment_record WHERE id = $1`, [p.id])).rows[0].state as string;
    expect(await state()).toBe("REPORTED");
    await billing.rejectPayment(db(), ctx(), p.id, { expectedVersion: p.version, reason: "SYNTHETIC rejected after cancel" });
    expect(await state()).toBe("REJECTED");
  });

  it("a cancelled booking takes no new payment report and its transitions are closed; credit is recorded as a decision only", async () => {
    const b = await book();
    await pay(b);
    await ops.cancelBooking(db(), ctx(), b.booking.id, { expectedVersion: await ver(b.booking.id), reason: "SYNTHETIC", financialHandling: "CREDIT", amountPesewas: 100 }, {}, N(T_BEFORE));
    expect((await errOf(billing.recordPayment(db(), ctx(), b.invoice.id, paymentBody(5)))).code).toBe("INVALID_TRANSITION");
    expect((await errOf(go(b, { target: "SCHEDULED" }, T_BEFORE))).code).toBe("INVALID_TRANSITION");
    expect((await q(`SELECT count(*)::int AS n FROM payment_adjustment WHERE invoice_id = $1`, [b.invoice.id])).rows[0].n).toBe(0);
  });
});

describe("incidents", () => {
  it("an open incident marks LIVE bookings blocked (derived), blocks new SCHEDULED and holds, and resolving unblocks", async () => {
    const lv = await live();
    const ready = await book();
    await pay(ready);
    await schedule(ready);
    await creative(ready);
    const opened = await incidents.openIncident(db(), ctx(), lv.placementId, { cause: "SYNTHETIC screen power failure", affectedFrom: "2030-12-24T06:00:00Z", response: "Engineer called" }, "req_i", N(T_MID));
    expect(opened).toMatchObject({ state: "OPEN", liveBookingsBlocked: 1, version: 1 });
    const view = await ops.getBookingOperations(db(), ctx(), lv.booking.id, N(T_MID));
    expect(view).toMatchObject({ status: "LIVE", blocked: true, openIncidents: 1 });
    expect(view.incidents).toHaveLength(1);
    const list = await bookings.listBookings(db(), ctx(), {});
    expect(list.find((r) => r.id === lv.booking.id)).toMatchObject({ status: "LIVE", blocked: true });
    expect(list.find((r) => r.id === ready.booking.id)).toMatchObject({ blocked: false });
    expect(await status(lv.booking.id)).toBe("LIVE");

    // New holds on the placement are refused while the incident is open.
    expect((await errOf(holdRange(lv.placementId, "2031-03-01", "2031-03-05"))).code).toBe("INVENTORY_BLOCKED");
    const blocked = await errOf(holdRange(lv.placementId, "2031-03-01", "2031-03-05"));
    expect(blocked.message).toMatch(/open incident/);

    const resolved = await incidents.resolveIncident(db(), ctx(), opened.id, { expectedVersion: 1, response: "Power restored", makegoodDecision: "MAKEGOOD" }, "req_i", N("2030-12-24T12:00:00Z"));
    expect(resolved).toMatchObject({ state: "RESOLVED", makegoodDecision: "MAKEGOOD", version: 2 });
    expect((await ops.getBookingOperations(db(), ctx(), lv.booking.id, N(T_MID))).blocked).toBe(false);
    await holdRange(lv.placementId, "2031-03-01", "2031-03-05");
    // The scheduled booking on another placement is unaffected by this one.
    expect((await go(ready, { target: "SCHEDULED" }, T_BEFORE)).data.status).toBe("SCHEDULED");
  });

  it("an open incident blocks SCHEDULED and LIVE of a booking on that placement, and a held quote cannot be confirmed", async () => {
    const b = await book();
    await pay(b);
    await schedule(b);
    await creative(b);
    const inc = await incidents.openIncident(db(), ctx(), b.placementId, { cause: "SYNTHETIC vandalism" }, undefined, N(T_BEFORE));
    expect(await blockedCodes(go(b, { target: "SCHEDULED" }, T_BEFORE))).toEqual(["OPEN_INCIDENT"]);
    await incidents.resolveIncident(db(), ctx(), inc.id, { expectedVersion: 1, response: "Repaired" }, undefined, N(T_BEFORE));
    await go(b, { target: "SCHEDULED" }, T_BEFORE);
    const inc2 = await incidents.openIncident(db(), ctx(), b.placementId, { cause: "SYNTHETIC second" }, undefined, N(T_MID));
    expect(await blockedCodes(go(b, ACTIVATE, T_MID))).toEqual(["OPEN_INCIDENT"]);
    expect(await status(b.booking.id)).toBe("SCHEDULED");
    await incidents.resolveIncident(db(), ctx(), inc2.id, { expectedVersion: 1, response: "Cleared" }, undefined, N(T_MID));
    await go(b, ACTIVATE, T_MID);
    expect(await status(b.booking.id)).toBe("LIVE");

    // Confirm of an existing hold is a new commitment and is refused while an incident is open.
    const other = await confirmedBooking(database, admin.id, orgId, undefined, { startDate: "2031-02-01", endDate: "2031-02-04" });
    const held = await holdRange(other.placementId, "2031-04-01", "2031-04-03");
    await incidents.openIncident(db(), ctx(), other.placementId, { cause: "SYNTHETIC third" }, undefined, N(T_MID));
    const err = await errOf(
      res.confirmQuote(db(), ctx(), held.data.quote.id, { expectedVersion: held.data.quote.version, termsVersion: "t-1", contractRef: "SYNTHETIC-PROOF-2", acceptanceReceivedAt: new Date(NOW.getTime() + 30 * 60_000).toISOString() }, {}, { now: new Date(NOW.getTime() + 60 * 60_000) }),
    );
    expect(err.code).toBe("INVENTORY_BLOCKED");
    expect((await q(`SELECT status FROM quote WHERE id = $1`, [held.data.quote.id])).rows[0].status).toBe("SENT");
  });

  it("validates, versions and finalizes incidents; resolved incidents and deletes are refused by the database", async () => {
    const b = await book();
    const bad = await errOf(incidents.openIncident(db(), ctx(), b.placementId, { cause: " " }));
    expect(bad.code).toBe("VALIDATION_ERROR");
    expect((await errOf(incidents.openIncident(db(), ctx(), b.placementId, { cause: "x", affectedFrom: "2030-12-24T10:00:00Z", affectedTo: "2030-12-24T09:00:00Z" }))).code).toBe("VALIDATION_ERROR");
    expect((await errOf(incidents.openIncident(db(), ctx(), "00000000-0000-4000-8000-000000000000", { cause: "x" }))).code).toBe("NOT_FOUND");
    const inc = await incidents.openIncident(db(), ctx(), b.placementId, { cause: "SYNTHETIC cause" }, undefined, N(T_MID));
    expect((await errOf(incidents.resolveIncident(db(), ctx(), inc.id, { expectedVersion: 7, response: "x" }))).code).toBe("VERSION_CONFLICT");
    expect((await errOf(incidents.resolveIncident(db(), ctx(), inc.id, { expectedVersion: 1, response: "" }))).code).toBe("VALIDATION_ERROR");
    expect((await incidents.listIncidents(db(), ctx(), b.placementId, { state: "OPEN" })).map((i) => i.id)).toEqual([inc.id]);
    await incidents.resolveIncident(db(), ctx(), inc.id, { expectedVersion: 1, response: "Done" }, undefined, N(T_MID));
    expect((await errOf(incidents.resolveIncident(db(), ctx(), inc.id, { expectedVersion: 2, response: "again" }))).code).toBe("INVALID_TRANSITION");
    expect(await incidents.listIncidents(db(), ctx(), b.placementId, { state: "OPEN" })).toEqual([]);
    await expectPgError(q(`UPDATE incident SET cause = 'edited' WHERE id = $1`, [inc.id]), PG.integrity);
    await expectPgError(q(`UPDATE incident SET state = 'OPEN', resolved_at = NULL WHERE id = $1`, [inc.id]), PG.integrity);
    await expectPgError(q(`DELETE FROM incident WHERE id = $1`, [inc.id]), PG.integrity);
    const audit = JSON.stringify((await q(`SELECT metadata FROM audit_event WHERE entity_id = $1`, [inc.id])).rows);
    expect(audit).not.toContain("SYNTHETIC cause");
    expect((await q(`SELECT resolved_by FROM incident WHERE id = $1`, [inc.id])).rows[0].resolved_by).toBe(admin.id);
  });

  it("concurrent hold and incident open never leave a hold on an incident placement unnoticed", async () => {
    const b = await book();
    const results = await Promise.allSettled([holdRange(b.placementId, "2031-05-01", "2031-05-03"), incidents.openIncident(db(), ctx(), b.placementId, { cause: "SYNTHETIC race" }, undefined, N(T_MID))]);
    expect(results[1]!.status).toBe("fulfilled");
    // Whatever the order, a hold made after the incident exists is refused.
    expect((await errOf(holdRange(b.placementId, "2031-06-01", "2031-06-03"))).code).toBe("INVENTORY_BLOCKED");
  });
});

describe("authorization of every service method", () => {
  it("refuses non-staff and inactive staff before reading or writing anything", async () => {
    const b = await book();
    const inactive = await makeStaff(database);
    await deactivate(database, inactive.id);
    const before = await snap(b.booking.id);
    const id = b.booking.id;
    for (const who of [{ userId: outsider.id }, { userId: inactive.id }, { userId: "" }]) {
      const calls = [
        () => ops.getBookingOperations(db(), who, id),
        () => ops.recordSchedule(db(), who, id, { expectedVersion: 1, operatingWindow: "a", deviceReference: "b" }),
        () => ops.recordGateRecord(db(), who, id, "CREATIVE_APPROVED", { expectedVersion: 1, reason: "r" }),
        () => ops.recordGateRecord(db(), who, id, "REPORT_EVIDENCE", { expectedVersion: 1, reason: "r" }),
        () => ops.transitionBooking(db(), who, id, { expectedVersion: 1, target: "SCHEDULED" }),
        () => ops.cancelBooking(db(), who, id, { expectedVersion: 1, reason: "r", financialHandling: "NO_REFUND_DUE" }),
        () => incidents.openIncident(db(), who, b.placementId, { cause: "x" }),
        () => incidents.resolveIncident(db(), who, "00000000-0000-4000-8000-000000000000", { expectedVersion: 1, response: "x" }),
        () => incidents.listIncidents(db(), who, b.placementId),
        () => bookings.listBookings(db(), who, {}),
      ];
      for (const c of calls) expect((await errOf(c())).code).toBe("FORBIDDEN");
    }
    expect(await snap(id)).toEqual(before);
  });
});
