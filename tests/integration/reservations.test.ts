import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicSettings } from "../../src/db/schema";
import { AdminError } from "../../src/modules/admin/errors";
import * as quotes from "../../src/modules/quotes/service";
import * as res from "../../src/modules/reservations/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { deactivate, makeStaff, type TestStaff } from "./helpers/admin";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertOrganization } from "./helpers/release-b";
import { createEligiblePlacement } from "./helpers/commercial";

let database: TestDatabase;
let admin: TestStaff;
let outsider: TestStaff;
let orgId: string;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const NOW = new Date("2030-06-01T12:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const deps = { now: NOW, photoExists: async () => true };
const VALID_UNTIL = "2030-07-01T00:00:00Z";
const START = "2031-01-01";
const END = "2031-01-08";
let seq = 0;

beforeAll(async () => {
  database = await createMigratedDatabase();
  admin = await makeStaff(database);
  outsider = await makeStaff(database, { asStaff: false });
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
  orgId = await insertOrganization(database.pool);
});
afterAll(async () => {
  await database.drop();
});

const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected AdminError");
};

async function eligible(format: "WALL" | "SCREEN" = "WALL") {
  const p = await createEligiblePlacement(database, admin.id, format, deps, ++seq);
  return { placementId: p.placementId, format };
}

/** Synthetic arithmetic amounts, entered per line as the founder would. Not rates. */
const line = (placementId: string, format: "WALL" | "SCREEN", extra: Record<string, unknown> = {}) => ({
  placementId,
  format,
  startDate: START,
  endDate: END,
  quantity: 1,
  unitRatePesewas: 100,
  mediaPesewas: 100,
  productionPesewas: 10,
  discountPesewas: 5,
  taxPesewas: 2,
  taxLabel: "SYNTHETIC levy",
  ...extra,
});

async function sentQuote(lines: unknown[], extra: Record<string, unknown> = {}) {
  const d = await quotes.createQuote(db(), ctx(), { organizationId: orgId, validUntil: VALID_UNTIL, lines, ...extra }, "req_test", { now: NOW });
  return quotes.sendQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version }, "req_test", { now: NOW });
}
const hold = (id: string, v: number, options: res.RequestOptions = {}, now = NOW) => res.holdQuote(db(), ctx(), id, { expectedVersion: v }, options, { now });
const PROOF = { termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF-1", acceptanceReceivedAt: at(30).toISOString() };
const confirm = (id: string, v: number, extra: Record<string, unknown> = {}, options: res.RequestOptions = {}, now = at(60)) =>
  res.confirmQuote(db(), ctx(), id, { expectedVersion: v, ...PROOF, ...extra }, options, { now });
const heldCount = async (quoteId: string) => (await q(`SELECT count(*)::int AS n FROM reservation r JOIN quote_line l ON l.id = r.quote_line_id WHERE l.quote_id = $1 AND r.state = 'HELD'`, [quoteId])).rows[0].n as number;
const count = async (table: string) => (await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;

describe("hold", () => {
  it("holds a wall with an explicit UTC expiry from the quote's own hold hours and bumps the version", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")], { holdDurationHours: 6 });
    const held = await hold(s.quote.id, s.quote.version, { requestId: "req_h" });
    expect(held.replayed).toBe(false);
    expect(held.data.quote.version).toBe(s.quote.version + 1);
    expect(held.data.holds).toHaveLength(1);
    expect(held.data.holds[0]).toMatchObject({ unitKey: "WALL-1", startDate: START, endDate: END });
    expect(new Date(held.data.holds[0]!.holdExpiresAt).toISOString()).toBe(at(360).toISOString());
    const row = (await q(`SELECT state, hold_expires_at FROM reservation`)).rows.find((r) => r.state === "HELD" && r.hold_expires_at.toISOString() === at(360).toISOString());
    expect(row).toBeTruthy();
    expect((await q(`SELECT action, metadata FROM audit_event WHERE entity_id = $1 AND action = 'QUOTE_HELD'`, [s.quote.id])).rows[0].metadata).toMatchObject({ lines: 1, units: 1, holdHours: 6 });
  });

  it("only holds a SENT quote, with the current version, and never twice", async () => {
    const f = await eligible("WALL");
    const d = await quotes.createQuote(db(), ctx(), { organizationId: orgId, validUntil: VALID_UNTIL, lines: [line(f.placementId, "WALL")] }, undefined, { now: NOW });
    expect((await errOf(hold(d.quote.id, d.quote.version))).code).toBe("INVALID_TRANSITION");
    const s = await quotes.sendQuote(db(), ctx(), d.quote.id, { expectedVersion: d.quote.version }, undefined, { now: NOW });
    expect((await errOf(hold(s.quote.id, s.quote.version + 5))).code).toBe("VERSION_CONFLICT");
    const held = await hold(s.quote.id, s.quote.version);
    const again = await errOf(hold(s.quote.id, held.data.quote.version));
    expect(again.code).toBe("INVALID_TRANSITION");
    expect(again.message).toContain("already has an active hold");
    expect(await heldCount(s.quote.id)).toBe(1);
  });

  it("a conditional quote cannot hold and says why", async () => {
    const prospect = await sentQuote([{ ...line(randomUUID(), "WALL"), placementId: null, scopeNote: "SYNTHETIC prospect wall" }]);
    expect(prospect.quote.conditional).toBe(true);
    const e = await errOf(hold(prospect.quote.id, prospect.quote.version));
    expect(e.code).toBe("INVALID_TRANSITION");
    expect(e.message).toContain("subject to approvals and site availability");
    expect(await count("reservation")).toBe((await q(`SELECT count(*)::int AS n FROM reservation`)).rows[0].n);
  });

  it("an ineligible placement (paused after sending) blocks the hold and leaves nothing behind", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    await q(`UPDATE placement SET state = 'PAUSED' WHERE id = $1`, [f.placementId]);
    const e = await errOf(hold(s.quote.id, s.quote.version));
    expect(e.code).toBe("INVENTORY_BLOCKED");
    expect(await heldCount(s.quote.id)).toBe(0);
    expect((await q(`SELECT version FROM quote WHERE id = $1`, [s.quote.id])).rows[0].version).toBe(s.quote.version);
  });

  it("an expired approval blocks the hold at the hold time", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")], { validUntil: "2031-06-01T00:00:00Z" });
    const e = await errOf(res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: new Date("2031-01-02T00:00:00Z") }));
    expect(e.code).toBe("INVENTORY_BLOCKED");
    expect(await heldCount(s.quote.id)).toBe(0);
  });
});

describe("hold concurrency against real PostgreSQL", () => {
  it("two concurrent holds of the same wall and overlapping dates: exactly one succeeds, the other is a typed 409", async () => {
    const f = await eligible("WALL");
    const a = await sentQuote([line(f.placementId, "WALL")]);
    const b = await sentQuote([line(f.placementId, "WALL", { startDate: "2031-01-04", endDate: "2031-01-12" })]);
    const results = await Promise.allSettled([hold(a.quote.id, a.quote.version), hold(b.quote.id, b.quote.version)]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(bad).toHaveLength(1);
    const err = bad[0]!.reason as AdminError;
    expect(err.code).toBe("AVAILABILITY_CONFLICT");
    expect(err.status).toBe(409);
    expect(err.fields).toHaveProperty("alternateEnquiry");
    expect((await q(`SELECT count(*)::int AS n FROM reservation r JOIN inventory_unit u ON u.id = r.inventory_unit_id WHERE u.placement_id = $1 AND r.state = 'HELD'`, [f.placementId])).rows[0].n).toBe(1);
  });

  it("8 sellable screen units and 9 concurrent holds of identical days: exactly 8 succeed, host units are never allocated", async () => {
    const f = await eligible("SCREEN");
    const sent = [];
    for (let i = 0; i < 9; i++) sent.push(await sentQuote([line(f.placementId, "SCREEN")]));
    const results = await Promise.allSettled(sent.map((s) => hold(s.quote.id, s.quote.version)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(8);
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(failed).toHaveLength(1);
    expect((failed[0]!.reason as AdminError).code).toBe("AVAILABILITY_CONFLICT");
    const held = (await q(`SELECT u.unit_key FROM reservation r JOIN inventory_unit u ON u.id = r.inventory_unit_id WHERE u.placement_id = $1 AND r.state = 'HELD' ORDER BY u.unit_key`, [f.placementId])).rows.map((r) => r.unit_key);
    expect(held).toEqual(["PAID-01", "PAID-02", "PAID-03", "PAID-04", "PAID-05", "PAID-06", "PAID-07", "PAID-08"]);
  });

  it("a quantity line takes several units and a second line on the same placement cannot reuse them", async () => {
    const f = await eligible("SCREEN");
    const s = await sentQuote([line(f.placementId, "SCREEN", { quantity: 5 }), line(f.placementId, "SCREEN", { quantity: 3 })]);
    const held = await hold(s.quote.id, s.quote.version);
    expect(held.data.holds).toHaveLength(8);
    expect(new Set(held.data.holds.map((h) => h.unitKey)).size).toBe(8);
    const over = await sentQuote([line(f.placementId, "SCREEN", { quantity: 1 })]);
    expect((await errOf(hold(over.quote.id, over.quote.version))).code).toBe("AVAILABILITY_CONFLICT");
  });

  it("adjacent ranges both succeed, and so do disjoint dates", async () => {
    const f = await eligible("WALL");
    const first = await sentQuote([line(f.placementId, "WALL", { startDate: "2031-03-01", endDate: "2031-03-08" })]);
    const adjacent = await sentQuote([line(f.placementId, "WALL", { startDate: "2031-03-08", endDate: "2031-03-15" })]);
    const disjoint = await sentQuote([line(f.placementId, "WALL", { startDate: "2031-06-01", endDate: "2031-06-08" })]);
    const results = await Promise.allSettled([first, adjacent, disjoint].map((s) => hold(s.quote.id, s.quote.version)));
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    const overlapOne = await sentQuote([line(f.placementId, "WALL", { startDate: "2031-03-07", endDate: "2031-03-09" })]);
    expect((await errOf(hold(overlapOne.quote.id, overlapOne.quote.version))).code).toBe("AVAILABILITY_CONFLICT");
  });

  it("a multi-line quote whose last line conflicts rolls the whole hold back: zero rows, version and audit unchanged", async () => {
    const ids = [(await eligible("WALL")).placementId, (await eligible("WALL")).placementId].sort();
    const [early, late] = ids as [string, string];
    const blocker = await sentQuote([line(late, "WALL")]);
    await hold(blocker.quote.id, blocker.quote.version);
    const multi = await sentQuote([line(early, "WALL"), line(late, "WALL")]);
    const before = await count("reservation");
    const e = await errOf(hold(multi.quote.id, multi.quote.version));
    expect(e.code).toBe("AVAILABILITY_CONFLICT");
    expect(e.fields).toHaveProperty("alternateEnquiry");
    expect(await heldCount(multi.quote.id)).toBe(0);
    expect(await count("reservation")).toBe(before);
    expect((await q(`SELECT version FROM quote WHERE id = $1`, [multi.quote.id])).rows[0].version).toBe(multi.quote.version);
    expect((await q(`SELECT count(*)::int AS n FROM audit_event WHERE entity_id = $1 AND action = 'QUOTE_HELD'`, [multi.quote.id])).rows[0].n).toBe(0);
    // The free placement was not consumed: a separate quote can still hold it.
    const other = await sentQuote([line(early, "WALL")]);
    await expect(hold(other.quote.id, other.quote.version)).resolves.toBeTruthy();
  });

  it("the database exclusion constraint still refuses an overlapping active row written around the engine", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    await hold(s.quote.id, s.quote.version);
    const unit = (await q(`SELECT id FROM inventory_unit WHERE placement_id = $1`, [f.placementId])).rows[0].id;
    const other = await sentQuote([line(f.placementId, "WALL", { startDate: "2031-05-01", endDate: "2031-05-08" })]);
    const otherLine = (await q(`SELECT id FROM quote_line WHERE quote_id = $1`, [other.quote.id])).rows[0].id;
    await expectPgError(
      q(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, '2031-01-03', '2031-01-05', 'HELD', '2099-01-01')`, [unit, otherLine]),
      "23P01",
    );
  });
});

describe("expiry", () => {
  it("an expired hold stops blocking: the explicit expiry under lock frees the capacity for another quote", async () => {
    const f = await eligible("WALL");
    const a = await sentQuote([line(f.placementId, "WALL")], { holdDurationHours: 1 });
    const b = await sentQuote([line(f.placementId, "WALL")]);
    await hold(a.quote.id, a.quote.version);
    expect((await errOf(hold(b.quote.id, b.quote.version, {}, at(30)))).code).toBe("AVAILABILITY_CONFLICT");
    const later = at(61);
    const held = await hold(b.quote.id, b.quote.version, {}, later);
    expect(held.data.holds).toHaveLength(1);
    expect((await q(`SELECT state FROM reservation r JOIN quote_line l ON l.id = r.quote_line_id WHERE l.quote_id = $1`, [a.quote.id])).rows.map((r) => r.state)).toEqual(["EXPIRED"]);
  });

  it("reads and the admin action expire lapsed holds; the quote stays SENT and the sweep is counts only", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")], { holdDurationHours: 1 });
    await hold(s.quote.id, s.quote.version);
    const read = await quotes.getQuote(db(), ctx(), s.quote.id, { now: at(90) });
    expect(read.holds).toHaveLength(0);
    expect(read.quote.status).toBe("SENT");

    const g = await eligible("WALL");
    const t = await sentQuote([line(g.placementId, "WALL")], { holdDurationHours: 1 });
    await hold(t.quote.id, t.quote.version);
    const swept = await res.expireDueHoldsAction(db(), ctx(), {}, "req_x", { now: at(90) });
    expect(swept).toEqual({ expiredQuotes: 0, releasedHolds: 0, expiredHolds: 1 });
    expect(Object.keys(swept).sort()).toEqual(["expiredHolds", "expiredQuotes", "releasedHolds"]);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'HOLDS_EXPIRED_BY_ADMIN'`)).rows;
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toMatch(/@|contact/);
  });

  it("a quote past its validity expires, releasing its hold", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")], { holdDurationHours: 720 });
    await hold(s.quote.id, s.quote.version);
    const r = await res.expireDueHoldsSystem(db(), new Date("2030-07-02T00:00:00Z"), 50);
    expect(r.expiredQuotes).toBeGreaterThanOrEqual(1);
    expect(await heldCount(s.quote.id)).toBe(0);
    expect((await q(`SELECT status FROM quote WHERE id = $1`, [s.quote.id])).rows[0].status).toBe("EXPIRED");
  });
});

describe("release and withdrawal", () => {
  it("releases a hold and keeps the quote SENT, frees the dates, and refuses to release twice", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    const released = await res.releaseQuoteHold(db(), ctx(), s.quote.id, { expectedVersion: held.data.quote.version }, { requestId: "req_r" }, { now: NOW });
    expect(released.data.quote.status).toBe("SENT");
    expect(released.data.holds).toHaveLength(0);
    expect((await q(`SELECT state FROM reservation r JOIN quote_line l ON l.id = r.quote_line_id WHERE l.quote_id = $1`, [s.quote.id])).rows.map((r) => r.state)).toEqual(["RELEASED"]);
    expect((await errOf(res.releaseQuoteHold(db(), ctx(), s.quote.id, { expectedVersion: released.data.quote.version }, {}, { now: NOW }))).code).toBe("INVALID_TRANSITION");
    const other = await sentQuote([line(f.placementId, "WALL")]);
    await expect(hold(other.quote.id, other.quote.version)).resolves.toBeTruthy();
  });

  it("withdrawing a held quote releases its hold in the same transaction", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    await quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: held.data.quote.version, status: "WITHDRAWN", reason: "SYNTHETIC reason" }, undefined, { now: NOW });
    expect(await heldCount(s.quote.id)).toBe(0);
  });
});

describe("idempotency", () => {
  it("replays the same Idempotency-Key with the same response and writes nothing twice", async () => {
    const f = await eligible("SCREEN");
    const s = await sentQuote([line(f.placementId, "SCREEN", { quantity: 2 })]);
    const key = `key-${randomUUID()}`;
    const first = await hold(s.quote.id, s.quote.version, { idempotencyKey: key });
    const rows = await count("reservation");
    const audits = await count("audit_event");
    const second = await hold(s.quote.id, s.quote.version, { idempotencyKey: key });
    expect(second.replayed).toBe(true);
    expect(second.data).toEqual(JSON.parse(JSON.stringify(first.data)));
    expect(await count("reservation")).toBe(rows);
    expect(await count("audit_event")).toBe(audits);
    expect(await heldCount(s.quote.id)).toBe(2);
  });

  it("refuses the same key with a different body, and concurrent same-key requests create one hold set", async () => {
    const f = await eligible("SCREEN");
    const s = await sentQuote([line(f.placementId, "SCREEN", { quantity: 2 })]);
    const key = `key-${randomUUID()}`;
    const results = await Promise.allSettled([1, 2, 3].map(() => hold(s.quote.id, s.quote.version, { idempotencyKey: key })));
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const flags = results.map((r) => (r as PromiseFulfilledResult<{ replayed: boolean }>).value.replayed).sort();
    expect(flags).toEqual([false, true, true]);
    expect(await heldCount(s.quote.id)).toBe(2);
    const e = await errOf(hold(s.quote.id, s.quote.version + 1, { idempotencyKey: key }));
    expect(e.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("rejects a malformed key before any work", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const e = await errOf(hold(s.quote.id, s.quote.version, { idempotencyKey: "short" }));
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.fields).toHaveProperty("idempotencyKey");
  });

  it("a failed hold does not store a response, so a retry after capacity frees up succeeds", async () => {
    const f = await eligible("WALL");
    const a = await sentQuote([line(f.placementId, "WALL")]);
    const b = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(a.quote.id, a.quote.version);
    const key = `key-${randomUUID()}`;
    expect((await errOf(hold(b.quote.id, b.quote.version, { idempotencyKey: key }))).code).toBe("AVAILABILITY_CONFLICT");
    await res.releaseQuoteHold(db(), ctx(), a.quote.id, { expectedVersion: held.data.quote.version }, {}, { now: NOW });
    const retry = await hold(b.quote.id, b.quote.version, { idempotencyKey: key });
    expect(retry.replayed).toBe(false);
    expect(retry.data.holds).toHaveLength(1);
  });
});

describe("confirm", () => {
  it("atomically turns the HELD set into COMMITTED with one booking, line snapshots, an accepted quote and exactly one invoice", async () => {
    const f = await eligible("SCREEN");
    const g = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "SCREEN", { quantity: 2 }), line(g.placementId, "WALL", { endDate: "2031-01-15" })]);
    const held = await hold(s.quote.id, s.quote.version);
    const invoices = await count("invoice");
    const done = await confirm(s.quote.id, held.data.quote.version, { note: "SYNTHETIC note" });
    expect(done.replayed).toBe(false);
    expect(done.data.booking).toMatchObject({ status: "CONFIRMED", quoteId: s.quote.id, startDate: START, endDate: "2031-01-15" });
    expect(done.data.booking.reference).toMatch(/^BK-[A-HJ-NP-Z2-9]{8}$/);
    expect(done.data.booking.lines).toHaveLength(2);
    expect(done.data.booking.lines.flatMap((l) => l.unitKeys).sort()).toEqual(["PAID-01", "PAID-02", "WALL-1"]);
    expect(done.data.booking.lines.every((l) => l.amountPesewas === "107")).toBe(true);
    expect(done.data.quote.quote).toMatchObject({ status: "ACCEPTED", termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF-1", acceptanceNote: "SYNTHETIC note", version: held.data.quote.version + 1 });
    expect(done.data.quote.quote.acceptedBy).toBe(admin.id);
    expect(done.data.quote.holds).toHaveLength(0);
    expect((await q(`SELECT state, count(*)::int AS n FROM reservation r JOIN inventory_unit u ON u.id = r.inventory_unit_id WHERE u.placement_id = ANY($1) GROUP BY state`, [[f.placementId, g.placementId]])).rows).toEqual([{ state: "COMMITTED", n: 3 }]);
    expect((await q(`SELECT count(*)::int AS n FROM reservation WHERE state = 'COMMITTED' AND hold_expires_at IS NULL AND quote_line_id IS NULL AND booking_line_id IS NOT NULL AND inventory_unit_id IN (SELECT id FROM inventory_unit WHERE placement_id = ANY($1))`, [[f.placementId, g.placementId]])).rows[0].n).toBe(3);
    // B5: exactly one invoice, a snapshot of the accepted quote totals, created in the same transaction. No payment exists.
    expect(await count("invoice")).toBe(invoices + 1);
    expect(await count("payment_record")).toBe(0);
    expect(done.data.invoice).toMatchObject({ bookingId: done.data.booking.id, state: "ISSUED", currency: "GHS", subtotalPesewas: done.data.quote.quote.subtotalPesewas, taxPesewas: done.data.quote.quote.taxPesewas, totalPesewas: done.data.quote.quote.totalPesewas });
    expect(done.data.invoice.reference).toMatch(/^INV-[A-HJ-NP-Z2-9]{8}$/);
    expect(done.data.invoice.taxSnapshot).toMatchObject({ labels: ["SYNTHETIC levy"], taxStatus: "pending accountant approval" });
    expect(done.data.invoice.termsSnapshot).toMatchObject({ termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF-1", quoteReference: done.data.quote.quote.reference });
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
    const snap = (await q(`SELECT schedule_snapshot FROM booking_line WHERE booking_id = $1 ORDER BY start_date, id`, [done.data.booking.id])).rows[0].schedule_snapshot;
    expect(snap).toMatchObject({ source: "confirmed quote line" });
  });

  it("accepted totals and lines are immutable afterwards, and an amendment is a new revision", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    const done = await confirm(s.quote.id, held.data.quote.version);
    await expectPgError(q(`UPDATE quote SET total_pesewas = 1, subtotal_pesewas = 1 WHERE id = $1`, [s.quote.id]), PG.integrity);
    await expectPgError(q(`UPDATE quote_line SET media_pesewas = 1, amount_pesewas = 1 WHERE quote_id = $1`, [s.quote.id]), PG.integrity);
    const amended = await quotes.amendQuote(db(), ctx(), s.quote.id, { expectedVersion: done.data.quote.quote.version }, undefined, { now: at(61) });
    expect(amended.quote).toMatchObject({ revision: 2, status: "DRAFT", supersedesQuoteId: s.quote.id });
    expect((await q(`SELECT total_pesewas, status FROM quote WHERE id = $1`, [s.quote.id])).rows[0]).toMatchObject({ total_pesewas: "107", status: "ACCEPTED" });
  });

  it("an identical repeat returns the existing booking; a different proof is refused; one booking exists", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    const first = await confirm(s.quote.id, held.data.quote.version);
    const again = await confirm(s.quote.id, held.data.quote.version);
    expect(again.data.booking.id).toBe(first.data.booking.id);
    expect(again.data.booking.reference).toBe(first.data.booking.reference);
    expect(again.data.invoice.id).toBe(first.data.invoice.id);
    expect(again.data.invoice.reference).toBe(first.data.invoice.reference);
    expect((await q(`SELECT count(*)::int AS n FROM invoice WHERE booking_id = $1`, [first.data.booking.id])).rows[0].n).toBe(1);
    expect((await errOf(confirm(s.quote.id, held.data.quote.version, { contractRef: "SYNTHETIC-OTHER" }))).code).toBe("INVALID_TRANSITION");
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
  });

  it("concurrent confirms of the same quote create exactly one booking and every caller sees it", async () => {
    const f = await eligible("SCREEN");
    const s = await sentQuote([line(f.placementId, "SCREEN", { quantity: 3 })]);
    const held = await hold(s.quote.id, s.quote.version);
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => confirm(s.quote.id, held.data.quote.version)));
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const ids = new Set(results.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof res.confirmQuote>>>).value.data.booking.id));
    expect(ids.size).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM booking_line WHERE booking_id = $1`, [[...ids][0]])).rows[0].n).toBe(1);
    // B5: one invoice, whichever caller won.
    const invoiceIds = new Set(results.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof res.confirmQuote>>>).value.data.invoice.id));
    expect(invoiceIds.size).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM invoice WHERE booking_id = $1`, [[...ids][0]])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM reservation WHERE state = 'COMMITTED' AND booking_line_id IN (SELECT id FROM booking_line WHERE booking_id = $1)`, [[...ids][0]])).rows[0].n).toBe(3);
  });

  it("concurrent confirms with Idempotency-Keys also create one booking", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    const key = `key-${randomUUID()}`;
    const results = await Promise.all([1, 2].map(() => confirm(s.quote.id, held.data.quote.version, {}, { idempotencyKey: key })));
    expect(results[0]!.data.booking.id).toBe(results[1]!.data.booking.id);
    expect(results[0]!.data.invoice.id).toBe(results[1]!.data.invoice.id);
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int AS n FROM invoice WHERE booking_id = $1`, [results[0]!.data.booking.id])).rows[0].n).toBe(1);
  });

  it("after the hold expires, confirm fails closed: no booking, quote still SENT, no new dates reserved", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")], { holdDurationHours: 1 });
    const held = await hold(s.quote.id, s.quote.version);
    const e = await errOf(confirm(s.quote.id, held.data.quote.version, { acceptanceReceivedAt: at(30).toISOString() }, {}, at(120)));
    expect(e.code).toBe("HOLD_REQUIRED");
    expect(e.status).toBe(409);
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(0);
    expect((await q(`SELECT status FROM quote WHERE id = $1`, [s.quote.id])).rows[0].status).toBe("SENT");
    expect((await q(`SELECT count(*)::int AS n FROM reservation r JOIN quote_line l ON l.id = r.quote_line_id WHERE l.quote_id = $1 AND r.state IN ('HELD', 'COMMITTED')`, [s.quote.id])).rows[0].n).toBe(0);
  });

  it("without a hold, confirm fails closed and does not hold for you", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    expect((await errOf(confirm(s.quote.id, s.quote.version))).code).toBe("HOLD_REQUIRED");
    expect(await heldCount(s.quote.id)).toBe(0);
  });

  it("requires documented written acceptance and refuses a future or pre-send receipt time", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    const v = held.data.quote.version;
    for (const bad of [{ termsVersion: "" }, { contractRef: "   " }, { acceptanceReceivedAt: "yesterday" }, { termsVersion: undefined }, { contractRef: undefined }, { acceptanceReceivedAt: undefined }, { extra: 1 }]) {
      const e = await errOf(res.confirmQuote(db(), ctx(), s.quote.id, { expectedVersion: v, ...PROOF, ...bad }, {}, { now: at(60) }));
      expect(e.code).toBe("VALIDATION_ERROR");
    }
    const future = await errOf(confirm(s.quote.id, v, { acceptanceReceivedAt: at(600).toISOString() }));
    expect(future.fields).toHaveProperty("acceptanceReceivedAt");
    const early = await errOf(confirm(s.quote.id, v, { acceptanceReceivedAt: at(-5).toISOString() }));
    expect(early.fields).toHaveProperty("acceptanceReceivedAt");
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(0);
    expect(await heldCount(s.quote.id)).toBe(1);
  });

  it("a placement that stops being eligible blocks the confirm and keeps the hold untouched", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    await q(`UPDATE placement SET state = 'PAUSED' WHERE id = $1`, [f.placementId]);
    expect((await errOf(confirm(s.quote.id, held.data.quote.version))).code).toBe("INVENTORY_BLOCKED");
    expect((await q(`SELECT status FROM quote WHERE id = $1`, [s.quote.id])).rows[0].status).toBe("SENT");
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(0);
    expect(await heldCount(s.quote.id)).toBe(1);
  });

  it("a conditional quote cannot be confirmed, and declined, expired or withdrawn quotes cannot", async () => {
    const prospect = await sentQuote([{ ...line(randomUUID(), "WALL"), placementId: null, scopeNote: "SYNTHETIC prospect wall" }]);
    const e = await errOf(confirm(prospect.quote.id, prospect.quote.version));
    expect(e.code).toBe("INVALID_TRANSITION");
    expect(e.message).toContain("subject to approvals and site availability");
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const closed = await quotes.closeQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version, status: "DECLINED", reason: "SYNTHETIC" }, undefined, { now: NOW });
    expect((await errOf(confirm(s.quote.id, closed.quote.version))).code).toBe("INVALID_TRANSITION");
  });

  it("the audit trail of hold and confirm is PII-free: ids, counts and codes only", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version, { requestId: "req_audit" });
    const done = await confirm(s.quote.id, held.data.quote.version, { note: "SYNTHETIC private note" }, { requestId: "req_audit" });
    const rows = (await q(`SELECT action, metadata FROM audit_event WHERE (entity_id = $1 OR entity_id = $2) ORDER BY occurred_at, id`, [s.quote.id, done.data.booking.id])).rows;
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["QUOTE_HELD", "QUOTE_ACCEPTED", "BOOKING_CONFIRMED"]));
    const invoiceAudit = (await q(`SELECT action, metadata FROM audit_event WHERE entity_id = $1`, [done.data.invoice.id])).rows;
    expect(invoiceAudit.map((r) => r.action)).toEqual(["INVOICE_ISSUED"]);
    expect(JSON.stringify(invoiceAudit)).not.toContain("SYNTHETIC");
    const text = JSON.stringify(rows);
    for (const secret of ["SYNTHETIC-PROOF-1", "SYNTHETIC private note", "terms-test-1", "@"]) expect(text).not.toContain(secret);
    const accepted = rows.find((r) => r.action === "QUOTE_ACCEPTED")!;
    expect(accepted.metadata).toMatchObject({ hasWrittenProof: true, lines: 1 });
  });
});

describe("authorization", () => {
  it("every engine method refuses a non-staff, inactive and revoked caller before reading anything", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const inactive = await makeStaff(database, { active: false });
    const revoked = await makeStaff(database);
    await deactivate(database, revoked.id);
    const before = await count("reservation");
    for (const who of [outsider, inactive, revoked]) {
      const c = { userId: who.id };
      const calls = [
        () => res.holdQuote(db(), c, s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW }),
        () => res.releaseQuoteHold(db(), c, s.quote.id, { expectedVersion: s.quote.version }, {}, { now: NOW }),
        () => res.confirmQuote(db(), c, s.quote.id, { expectedVersion: s.quote.version, ...PROOF }, {}, { now: at(60) }),
        () => res.expireDueHoldsAction(db(), c, {}, undefined, { now: NOW }),
      ];
      for (const call of calls) expect((await errOf(call())).code).toBe("FORBIDDEN");
    }
    for (const bad of [undefined, "", 5]) {
      expect((await errOf(res.holdQuote(db(), { userId: bad } as never, s.quote.id, { expectedVersion: 1 }))).code).toBe("FORBIDDEN");
    }
    expect(await count("reservation")).toBe(before);
  });

  it("unknown and malformed quote ids are plain NOT_FOUND for staff", async () => {
    for (const id of [randomUUID(), "not-a-uuid"]) {
      expect((await errOf(hold(id, 1))).code).toBe("NOT_FOUND");
      expect((await errOf(confirm(id, 1))).code).toBe("NOT_FOUND");
      expect((await errOf(res.releaseQuoteHold(db(), ctx(), id, { expectedVersion: 1 }))).code).toBe("NOT_FOUND");
    }
  });
});

describe("review follow-ups (B4)", () => {
  const flaky = (failures: number) => {
    let left = failures;
    return new Proxy(database.db, {
      get(target, prop) {
        if (prop === "transaction" && left > 0) {
          return () => {
            left--;
            return Promise.reject(Object.assign(new Error("deadlock detected"), { code: "40P01" }));
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as never;
  };

  it("the expiry sweep retries a deadlock inside a bounded loop, and a persistent one still surfaces", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const sleeps: number[] = [];
    const sleep = async (ms: number) => void sleeps.push(ms);
    const read = await quotes.getQuote(flaky(2), ctx(), s.quote.id, { now: NOW, sleep });
    expect(read.quote.id).toBe(s.quote.id);
    expect(sleeps).toHaveLength(2);
    sleeps.length = 0;
    const swept = await res.expireDueHoldsSystem(flaky(1), NOW, 5, undefined, sleep);
    expect(swept.expiredQuotes).toBeGreaterThanOrEqual(0);
    expect(sleeps).toHaveLength(1);
    sleeps.length = 0;
    await expect(quotes.getQuote(flaky(50), ctx(), s.quote.id, { now: NOW, sleep })).rejects.toMatchObject({ code: "40P01" });
    expect(sleeps).toHaveLength(3);
  });

  it("sweeps, reads and holds that overlap on the same lapsed rows never deadlock (no retry was needed)", async () => {
    let retries = 0;
    const sleep = async () => void retries++;
    for (let round = 0; round < 6; round++) {
      const f = await eligible("SCREEN");
      const a = await sentQuote([line(f.placementId, "SCREEN", { quantity: 3 })], { holdDurationHours: 1 });
      const b = await sentQuote([line(f.placementId, "SCREEN", { quantity: 3 })]);
      const c = await sentQuote([line(f.placementId, "SCREEN", { quantity: 2 })]);
      await hold(a.quote.id, a.quote.version);
      const later = at(90);
      const results = await Promise.allSettled([
        res.expireDueHoldsSystem(db(), later, 50, undefined, sleep),
        res.expireDueHoldsAction(db(), ctx(), {}, undefined, { now: later, sleep }),
        res.holdQuote(db(), ctx(), b.quote.id, { expectedVersion: b.quote.version }, {}, { now: later, sleep }),
        res.holdQuote(db(), ctx(), c.quote.id, { expectedVersion: c.quote.version }, {}, { now: later, sleep }),
        quotes.getQuote(db(), ctx(), a.quote.id, { now: later, sleep }),
        quotes.listQuotes(db(), ctx(), {}, { now: later, sleep }),
      ]);
      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      expect(await heldCount(a.quote.id)).toBe(0);
      expect(await heldCount(b.quote.id)).toBe(3);
      expect(await heldCount(c.quote.id)).toBe(2);
    }
    expect(retries).toBe(0);
  });

  it("a repeat confirm with any different acceptance field is a typed conflict; an identical repeat is idempotent", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL")]);
    const held = await hold(s.quote.id, s.quote.version);
    const v = held.data.quote.version;
    const first = await confirm(s.quote.id, v, { note: "SYNTHETIC note" });
    const same = await confirm(s.quote.id, v, { note: "SYNTHETIC note" });
    expect(same.data.booking.id).toBe(first.data.booking.id);
    for (const other of [{ note: "SYNTHETIC other" }, { note: undefined }, { acceptanceReceivedAt: at(31).toISOString() }, { termsVersion: "terms-test-2" }, { contractRef: "SYNTHETIC-OTHER" }]) {
      const e = await errOf(confirm(s.quote.id, v, { note: "SYNTHETIC note", ...other }));
      expect(e.code).toBe("INVALID_TRANSITION");
      expect(e.message).toContain("different acceptance details");
    }
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(1);
    // A note-less first confirm repeats idempotently with no note too.
    const g = await eligible("WALL");
    const t = await sentQuote([line(g.placementId, "WALL")]);
    const heldT = await hold(t.quote.id, t.quote.version);
    const one = await confirm(t.quote.id, heldT.data.quote.version);
    expect((await confirm(t.quote.id, heldT.data.quote.version)).data.booking.id).toBe(one.data.booking.id);
  });

  it("confirm re-checks that the organization is still ACTIVE and fails closed, keeping the hold", async () => {
    for (const lifecycle of ["SUSPENDED", "ARCHIVED"]) {
      const org = await insertOrganization(database.pool);
      const f = await eligible("WALL");
      const s = await sentQuote([line(f.placementId, "WALL")], { organizationId: org });
      const held = await hold(s.quote.id, s.quote.version);
      await q(`UPDATE organization SET lifecycle = $2 WHERE id = $1`, [org, lifecycle]);
      const e = await errOf(confirm(s.quote.id, held.data.quote.version));
      expect(e.code).toBe("VALIDATION_ERROR");
      expect(e.fields).toHaveProperty("organizationId");
      expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [s.quote.id])).rows[0].n).toBe(0);
      expect((await q(`SELECT status FROM quote WHERE id = $1`, [s.quote.id])).rows[0].status).toBe("SENT");
      expect(await heldCount(s.quote.id)).toBe(1);
    }
  });

  it("hold fails closed with a typed validation error once a line has ended (Accra date, end exclusive)", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL", { startDate: "2030-06-01", endDate: "2030-06-05" })], { validUntil: "2030-07-01T00:00:00Z" });
    // On the end date itself the line no longer runs (end exclusive): refused. Nothing is written.
    const e = await errOf(res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: new Date("2030-06-05T00:00:00Z") }));
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.fields).toHaveProperty("lines.0.endDate");
    expect(await heldCount(s.quote.id)).toBe(0);
    expect((await q(`SELECT version FROM quote WHERE id = $1`, [s.quote.id])).rows[0].version).toBe(s.quote.version);
    // The day before the end date the line is still running: allowed.
    const ok = await res.holdQuote(db(), ctx(), s.quote.id, { expectedVersion: s.quote.version }, {}, { now: new Date("2030-06-04T23:00:00Z") });
    expect(ok.data.holds).toHaveLength(1);
  });

  it("confirm allows a line that already started while its hold is live, and refuses one that has since ended", async () => {
    const f = await eligible("WALL");
    const s = await sentQuote([line(f.placementId, "WALL", { startDate: "2030-06-01", endDate: "2030-06-10" })]);
    const held = await hold(s.quote.id, s.quote.version);
    const done = await confirm(s.quote.id, held.data.quote.version);
    expect(done.data.booking.status).toBe("CONFIRMED");

    const g = await eligible("WALL");
    const t = await sentQuote([line(g.placementId, "WALL", { startDate: "2030-06-01", endDate: "2030-06-02" })], { holdDurationHours: 720 });
    const heldT = await hold(t.quote.id, t.quote.version);
    const e = await errOf(confirm(t.quote.id, heldT.data.quote.version, {}, {}, new Date("2030-06-02T01:00:00Z")));
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.fields).toHaveProperty("lines.0.endDate");
    expect((await q(`SELECT count(*)::int AS n FROM booking WHERE quote_id = $1`, [t.quote.id])).rows[0].n).toBe(0);
    expect(await heldCount(t.quote.id)).toBe(1);
  });
});
