import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertBookingFixture, insertHold, insertQuoteFixture, insertQuoteLine, insertRow, insertUnit } from "./helpers/release-b";

const EXCLUSION = "23P01";
// ON DELETE RESTRICT reports restrict_violation (23001), unlike NO ACTION (23503).
const RESTRICT = "23001";
const START = "2031-02-01";
const END = "2031-02-08";

let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

/** A fresh wall placement with one sellable unit and N draft quote lines to own holds. */
async function wallWithLines(lines: number) {
  const f = await insertQuoteFixture(database.pool);
  const unitId = await insertUnit(database.pool, f.placementId, "WALL-1");
  const quoteLines = [f.quoteLineId];
  for (let i = 1; i < lines; i++) quoteLines.push(await insertQuoteLine(database.pool, f.quoteId, f.placementId));
  return { ...f, unitId, quoteLines };
}

describe("reservation exclusion constraint", () => {
  it("rejects an empty or inverted range", async () => {
    const w = await wallWithLines(1);
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[0]!, END, END), PG.check, "reservation_positive_range");
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[0]!, END, START), PG.check, "reservation_positive_range");
  });

  it("rejects an overlapping HELD reservation on the same unit", async () => {
    const w = await wallWithLines(2);
    await insertHold(database.pool, w.unitId, w.quoteLines[0]!, START, END);
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[1]!, "2031-02-05", "2031-02-12"), EXCLUSION, "reservation_active_exclusion");
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[1]!, "2031-01-25", "2031-02-02"), EXCLUSION);
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[1]!, "2031-02-02", "2031-02-04"), EXCLUSION);
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[1]!, START, END), EXCLUSION);
  });

  it("allows adjacent half-open [start, end) ranges on the same unit", async () => {
    const w = await wallWithLines(3);
    await insertHold(database.pool, w.unitId, w.quoteLines[0]!, START, END);
    await insertHold(database.pool, w.unitId, w.quoteLines[1]!, END, "2031-02-15");
    await insertHold(database.pool, w.unitId, w.quoteLines[2]!, "2031-01-25", START);
  });

  it("blocks a HELD reservation against a COMMITTED one", async () => {
    const b = await insertBookingFixture(database.pool);
    const unitId = await insertUnit(database.pool, b.placementId, "WALL-1");
    await insertRow(database.pool, "reservation", { inventory_unit_id: unitId, booking_line_id: b.bookingLineId, start_date: START, end_date: END, state: "COMMITTED" });
    const other = await insertQuoteFixture(database.pool);
    const otherLine = await insertQuoteLine(database.pool, other.quoteId, b.placementId);
    await expectPgError(insertHold(database.pool, unitId, otherLine, "2031-02-03", "2031-02-10"), EXCLUSION);
  });

  it("two concurrent overlapping holds on one unit: exactly one succeeds (two real connections)", async () => {
    const w = await wallWithLines(2);
    const a = await database.pool.connect();
    const b = await database.pool.connect();
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      const sql = `INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, $3, $4, 'HELD', now() + interval '1 day')`;
      await a.query(sql, [w.unitId, w.quoteLines[0], START, END]);
      // The second insert waits on the first transaction's uncommitted range.
      const second = b.query(sql, [w.unitId, w.quoteLines[1], "2031-02-04", "2031-02-11"]).then(
        () => "succeeded",
        (e: { code?: string }) => e.code ?? "unknown",
      );
      await new Promise((r) => setTimeout(r, 300));
      await a.query("COMMIT");
      expect(await second).toBe(EXCLUSION);
      await b.query("ROLLBACK");
    } finally {
      a.release();
      b.release();
    }
    const rows = await database.pool.query(`SELECT count(*)::int AS n FROM reservation WHERE inventory_unit_id = $1`, [w.unitId]);
    expect(rows.rows[0].n).toBe(1);
  });

  it("a rolled back holder lets the waiting overlapping hold succeed", async () => {
    const w = await wallWithLines(2);
    const a = await database.pool.connect();
    const b = await database.pool.connect();
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      const sql = `INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, $3, $4, 'HELD', now() + interval '1 day')`;
      await a.query(sql, [w.unitId, w.quoteLines[0], START, END]);
      const second = b.query(sql, [w.unitId, w.quoteLines[1], START, END]).then(() => "succeeded", (e: { code?: string }) => e.code ?? "unknown");
      await new Promise((r) => setTimeout(r, 300));
      await a.query("ROLLBACK");
      expect(await second).toBe("succeeded");
      await b.query("COMMIT");
    } finally {
      a.release();
      b.release();
    }
  });

  it("many simultaneous overlapping holds: exactly one wins and the rest get 23P01", async () => {
    const w = await wallWithLines(8);
    const results = await Promise.all(
      w.quoteLines.map((line) =>
        database.pool
          .query(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, $3, $4, 'HELD', now() + interval '1 day')`, [w.unitId, line, START, END])
          .then(() => "succeeded", (e: { code?: string }) => e.code ?? "unknown"),
      ),
    );
    expect(results.filter((r) => r === "succeeded")).toHaveLength(1);
    expect(results.filter((r) => r === EXCLUSION)).toHaveLength(7);
  });

  it("RELEASED and EXPIRED rows do not block, and releasing frees the range", async () => {
    const w = await wallWithLines(4);
    const first = await insertHold(database.pool, w.unitId, w.quoteLines[0]!, START, END);
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[1]!, START, END), EXCLUSION);
    await database.pool.query(`UPDATE reservation SET state = 'RELEASED', hold_expires_at = NULL WHERE id = $1`, [first]);
    const second = await insertHold(database.pool, w.unitId, w.quoteLines[1]!, START, END);
    await database.pool.query(`UPDATE reservation SET state = 'EXPIRED' WHERE id = $1`, [second]);
    await insertHold(database.pool, w.unitId, w.quoteLines[2]!, START, END);
    // History rows inserted directly never block either.
    await insertRow(database.pool, "reservation", { inventory_unit_id: w.unitId, quote_line_id: w.quoteLines[3], start_date: START, end_date: END, state: "EXPIRED" });
    // Reactivating a history row over a live one is rejected.
    await expectPgError(database.pool.query(`UPDATE reservation SET state = 'HELD', hold_expires_at = now() + interval '1 day' WHERE id = $1`, [first]), EXCLUSION);
  });

  it("converts a HELD reservation into COMMITTED in one statement with no gap", async () => {
    const b = await insertBookingFixture(database.pool);
    const unitId = await insertUnit(database.pool, b.placementId, "WALL-1");
    const hold = await insertHold(database.pool, unitId, b.quoteLineId, START, END);
    await database.pool.query(`UPDATE reservation SET state = 'COMMITTED', booking_line_id = $2, quote_line_id = NULL, hold_expires_at = NULL WHERE id = $1`, [hold, b.bookingLineId]);
    const row = (await database.pool.query(`SELECT state, booking_line_id, quote_line_id FROM reservation WHERE id = $1`, [hold])).rows[0];
    expect(row).toEqual({ state: "COMMITTED", booking_line_id: b.bookingLineId, quote_line_id: null });
    const other = await insertQuoteFixture(database.pool);
    const otherLine = await insertQuoteLine(database.pool, other.quoteId, b.placementId);
    await expectPgError(insertHold(database.pool, unitId, otherLine, START, END), EXCLUSION);
  });

  it("8 distinct PAID units each allow exactly one booking for the same days", async () => {
    const f = await insertQuoteFixture(database.pool, { format: "SCREEN", capacity: 8, resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE" });
    const keys = Array.from({ length: 8 }, (_, i) => `PAID-0${i + 1}`);
    const units: string[] = [];
    for (const key of keys) units.push(await insertUnit(database.pool, f.placementId, key));
    const lines = [f.quoteLineId];
    for (let i = 1; i < 16; i++) lines.push(await insertQuoteLine(database.pool, f.quoteId, f.placementId, { format: "SCREEN" }));
    // First eight lines take one unit each for the same days.
    for (let i = 0; i < 8; i++) await insertHold(database.pool, units[i]!, lines[i]!, START, END);
    // The next eight cannot take any unit for those days.
    for (let i = 0; i < 8; i++) await expectPgError(insertHold(database.pool, units[i]!, lines[8 + i]!, START, END), EXCLUSION);
    const n = (await database.pool.query(`SELECT count(*)::int AS n FROM reservation WHERE inventory_unit_id = ANY($1)`, [units])).rows[0].n;
    expect(n).toBe(8);
  });

  it("the same line cannot hold the same unit twice while HELD", async () => {
    const w = await wallWithLines(1);
    await insertHold(database.pool, w.unitId, w.quoteLines[0]!, START, END);
    await expectPgError(insertHold(database.pool, w.unitId, w.quoteLines[0]!, "2031-03-01", "2031-03-08"), PG.unique, "reservation_held_line_unit_key");
  });
});

describe("non-sellable and inactive units", () => {
  it("HOST units are non-sellable at schema level", async () => {
    const f = await insertQuoteFixture(database.pool, { format: "SCREEN", capacity: 8, resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE" });
    await expectPgError(insertUnit(database.pool, f.placementId, "HOST-01", { sellable: true }), PG.check, "inventory_unit_host_not_sellable_check");
    const host = await insertUnit(database.pool, f.placementId, "HOST-01");
    await insertUnit(database.pool, f.placementId, "HOST-02");
    await expectPgError(database.pool.query(`UPDATE inventory_unit SET sellable = true WHERE id = $1`, [host]), PG.check, "inventory_unit_host_not_sellable_check");
    // Not sellable means not reservable.
    await expectPgError(insertHold(database.pool, host, f.quoteLineId, START, END), PG.integrity);
  });

  it("a non-sellable, paused or out-of-window unit cannot be held", async () => {
    const f = await insertQuoteFixture(database.pool, { format: "SCREEN", capacity: 8, resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE" });
    const hidden = await insertUnit(database.pool, f.placementId, "PAID-01", { sellable: false });
    const paused = await insertUnit(database.pool, f.placementId, "PAID-02", { operational_state: "PAUSED" });
    const windowed = await insertUnit(database.pool, f.placementId, "PAID-03", { active_from: "2031-02-03", active_to: "2031-02-20" });
    await expectPgError(insertHold(database.pool, hidden, f.quoteLineId, START, END), PG.integrity);
    await expectPgError(insertHold(database.pool, paused, f.quoteLineId, START, END), PG.integrity);
    await expectPgError(insertHold(database.pool, windowed, f.quoteLineId, START, END), PG.integrity);
    await insertHold(database.pool, windowed, f.quoteLineId, "2031-02-03", "2031-02-10");
  });

  it("validates unit keys, uniqueness per placement and the active window", async () => {
    const f = await insertQuoteFixture(database.pool);
    await expectPgError(insertUnit(database.pool, f.placementId, "SLOT-1"), PG.check, "inventory_unit_key_format_check");
    await insertUnit(database.pool, f.placementId, "WALL-1");
    await expectPgError(insertUnit(database.pool, f.placementId, "WALL-1"), PG.unique, "inventory_unit_placement_key_key");
    const other = await insertQuoteFixture(database.pool);
    await insertUnit(database.pool, other.placementId, "WALL-1");
    await expectPgError(insertUnit(database.pool, f.placementId, "WALL-2", { active_from: "2031-02-03", active_to: "2031-02-03" }), PG.check, "inventory_unit_active_range_check");
  });

  it("restricts deleting a unit that has reservations", async () => {
    const w = await wallWithLines(1);
    await insertHold(database.pool, w.unitId, w.quoteLines[0]!, START, END);
    await expectPgError(database.pool.query(`DELETE FROM inventory_unit WHERE id = $1`, [w.unitId]), RESTRICT, "reservation_inventory_unit_id_inventory_unit_id_fk");
  });
});

describe("reservation owner columns", () => {
  it("HELD requires a quote line, an expiry and no booking line", async () => {
    const b = await insertBookingFixture(database.pool);
    const unitId = await insertUnit(database.pool, b.placementId, "WALL-1");
    const base = { inventory_unit_id: unitId, start_date: START, end_date: END, state: "HELD", hold_expires_at: "2099-01-01T00:00:00Z" };
    await expectPgError(insertRow(database.pool, "reservation", base), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, quote_line_id: b.quoteLineId, hold_expires_at: null }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, quote_line_id: b.quoteLineId, booking_line_id: b.bookingLineId }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, booking_line_id: b.bookingLineId }), PG.check, "reservation_owner_check");
    await insertRow(database.pool, "reservation", { ...base, quote_line_id: b.quoteLineId });
  });

  it("COMMITTED requires a booking line and no quote line or expiry", async () => {
    const b = await insertBookingFixture(database.pool);
    const unitId = await insertUnit(database.pool, b.placementId, "WALL-1");
    const base = { inventory_unit_id: unitId, start_date: START, end_date: END, state: "COMMITTED" };
    await expectPgError(insertRow(database.pool, "reservation", base), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, quote_line_id: b.quoteLineId }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, booking_line_id: b.bookingLineId, quote_line_id: b.quoteLineId }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, booking_line_id: b.bookingLineId, hold_expires_at: "2099-01-01T00:00:00Z" }), PG.check, "reservation_owner_check");
    await insertRow(database.pool, "reservation", { ...base, booking_line_id: b.bookingLineId });
  });

  it("RELEASED keeps exactly one owner and EXPIRED keeps its quote line", async () => {
    const b = await insertBookingFixture(database.pool);
    const unitId = await insertUnit(database.pool, b.placementId, "WALL-1");
    const base = { inventory_unit_id: unitId, start_date: START, end_date: END };
    await expectPgError(insertRow(database.pool, "reservation", { ...base, state: "RELEASED" }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, state: "RELEASED", quote_line_id: b.quoteLineId, booking_line_id: b.bookingLineId }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, state: "EXPIRED", booking_line_id: b.bookingLineId }), PG.check, "reservation_owner_check");
    await expectPgError(insertRow(database.pool, "reservation", { ...base, state: "NOPE", quote_line_id: b.quoteLineId }), PG.check);
    await insertRow(database.pool, "reservation", { ...base, state: "RELEASED", booking_line_id: b.bookingLineId });
    await insertRow(database.pool, "reservation", { ...base, state: "EXPIRED", quote_line_id: b.quoteLineId });
  });

  it("restricts deleting a quote line or booking line that owns a reservation", async () => {
    const b = await insertBookingFixture(database.pool);
    const unitId = await insertUnit(database.pool, b.placementId, "WALL-1");
    await insertRow(database.pool, "reservation", { inventory_unit_id: unitId, booking_line_id: b.bookingLineId, start_date: START, end_date: END, state: "COMMITTED" });
    // The booking line trigger rejects DELETE first (23000); the FK would restrict it (23503) regardless.
    await expectPgError(database.pool.query(`DELETE FROM booking_line WHERE id = $1`, [b.bookingLineId]), PG.integrity);
  });
});
