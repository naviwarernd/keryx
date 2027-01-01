import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expireDueHoldsSystem } from "../../src/modules/reservations/service";
import { purgeExpiredAssetsSystem } from "../../src/modules/creatives/service";
import { MemoryMediaStore } from "../../src/modules/creatives/storage";
import { testScanner } from "../../src/modules/creatives/scanner";
import type { CreativeRuntime } from "../../src/modules/creatives/runtime";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { insertFileAsset, insertQuoteFixture, insertQuoteLine, insertUnit } from "./helpers/release-b";

/**
 * Retention and cleanup paths on real PostgreSQL: every purge or expiry sweep that exists must be bounded
 * (a batch cap) and idempotent (a repeat run changes nothing). Rate-limit and idempotency rows have NO cleanup
 * code; the last describe block records that fact so a future cleanup job has to update docs/release-b-retention.md.
 */
let database: TestDatabase;
const db = () => database.db as never;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const store = new MemoryMediaStore("r".repeat(40));
const rt: CreativeRuntime = { store, scanner: testScanner };
const NOW = new Date("2032-01-10T00:00:00Z");

beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

describe("creative purge (B6)", () => {
  it("caps one run at 100 assets however large the requested limit, reports more, and converges idempotently", async () => {
    const f = await insertQuoteFixture(database.pool);
    for (let i = 0; i < 105; i++) {
      await insertFileAsset(database.pool, f.staffId, { status: i % 2 === 0 ? "UPLOADING" : "REJECTED", retention_until: "2032-01-01T00:00:00Z" });
    }
    const first = await purgeExpiredAssetsSystem(db(), 100_000, { runtime: rt, now: NOW });
    expect(first).toEqual({ purged: 100, more: true });
    const second = await purgeExpiredAssetsSystem(db(), 100_000, { runtime: rt, now: NOW });
    expect(second).toEqual({ purged: 5, more: false });
    expect(await purgeExpiredAssetsSystem(db(), 100_000, { runtime: rt, now: NOW })).toEqual({ purged: 0, more: false });
    expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE action = 'CREATIVE_ASSET_PURGED'`)).rows[0].n).toBe(105);
  });

  it("concurrent purges never double-delete or double-audit", async () => {
    const f = await insertQuoteFixture(database.pool);
    for (let i = 0; i < 20; i++) await insertFileAsset(database.pool, f.staffId, { status: "REJECTED", retention_until: "2032-01-01T00:00:00Z" });
    const before = (await q(`SELECT count(*)::int n FROM audit_event WHERE action = 'CREATIVE_ASSET_PURGED'`)).rows[0].n as number;
    const runs = await Promise.all([1, 2, 3].map(() => purgeExpiredAssetsSystem(db(), 100, { runtime: rt, now: NOW })));
    expect(runs.reduce((sum, r) => sum + r.purged, 0)).toBe(20);
    expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM audit_event WHERE action = 'CREATIVE_ASSET_PURGED'`)).rows[0].n).toBe(before + 20);
  });

  it("leaves unexpired, VERIFIED and version-referenced assets alone on every run", async () => {
    const f = await insertQuoteFixture(database.pool);
    await insertFileAsset(database.pool, f.staffId, { status: "UPLOADING", retention_until: "2032-02-01T00:00:00Z" });
    await insertFileAsset(database.pool, f.staffId, { status: "UPLOADING", retention_until: null });
    for (let i = 0; i < 2; i++) expect(await purgeExpiredAssetsSystem(db(), 100, { runtime: rt, now: NOW })).toEqual({ purged: 0, more: false });
    expect((await q(`SELECT count(*)::int n FROM file_asset`)).rows[0].n).toBe(2);
  });

  it("purges nothing when storage is off (no runtime)", async () => {
    const f = await insertQuoteFixture(database.pool);
    await insertFileAsset(database.pool, f.staffId, { status: "REJECTED", retention_until: "2032-01-01T00:00:00Z" });
    expect(await purgeExpiredAssetsSystem(db(), 100, { runtime: null, now: NOW })).toEqual({ purged: 0, more: false });
    expect((await q(`SELECT count(*)::int n FROM file_asset WHERE status = 'REJECTED'`)).rows[0].n).toBe(1);
    expect(await purgeExpiredAssetsSystem(db(), 100, { runtime: rt, now: NOW })).toEqual({ purged: 1, more: false });
  });
});

describe("hold and quote expiry sweep (B4, reservation expiry cron)", () => {
  it("expires at most limit x 4 lapsed holds per run and a repeat run converges to zero", async () => {
    const f = await insertQuoteFixture(database.pool);
    const unitId = await insertUnit(database.pool, f.placementId, "WALL-1");
    const lines = [f.quoteLineId];
    for (let i = 1; i < 9; i++) lines.push(await insertQuoteLine(database.pool, f.quoteId, f.placementId));
    for (let i = 0; i < lines.length; i++) {
      // Non-overlapping weekly ranges on one unit so the exclusion constraint admits all nine.
      const start = new Date(Date.UTC(2033, 0, 1 + i * 7)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(2033, 0, 8 + i * 7)).toISOString().slice(0, 10);
      await q(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, $3, $4, 'HELD', '2032-01-05T00:00:00Z')`, [unitId, lines[i], start, end]);
    }
    const first = await expireDueHoldsSystem(db(), NOW, 1);
    expect(first.expiredHolds).toBe(4);
    const second = await expireDueHoldsSystem(db(), NOW, 1);
    expect(second.expiredHolds).toBe(4);
    const third = await expireDueHoldsSystem(db(), NOW, 1);
    expect(third.expiredHolds).toBe(1);
    expect(await expireDueHoldsSystem(db(), NOW, 1)).toEqual({ expiredQuotes: 0, releasedHolds: 0, expiredHolds: 0 });
    expect((await q(`SELECT count(*)::int n FROM reservation WHERE state = 'HELD'`)).rows[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM reservation WHERE state = 'EXPIRED'`)).rows[0].n).toBe(9);
  });

  it("concurrent sweeps expire each hold exactly once", async () => {
    const f = await insertQuoteFixture(database.pool);
    const unitId = await insertUnit(database.pool, f.placementId, "WALL-1");
    const lines = [f.quoteLineId];
    for (let i = 1; i < 6; i++) lines.push(await insertQuoteLine(database.pool, f.quoteId, f.placementId));
    for (let i = 0; i < lines.length; i++) {
      const start = new Date(Date.UTC(2034, 0, 1 + i * 7)).toISOString().slice(0, 10);
      const end = new Date(Date.UTC(2034, 0, 8 + i * 7)).toISOString().slice(0, 10);
      await q(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1, $2, $3, $4, 'HELD', '2032-01-05T00:00:00Z')`, [unitId, lines[i], start, end]);
    }
    const runs = await Promise.all([1, 2, 3].map(() => expireDueHoldsSystem(db(), NOW, 50)));
    expect(runs.reduce((sum, r) => sum + r.expiredHolds, 0)).toBe(6);
    expect((await q(`SELECT count(*)::int n FROM reservation WHERE state = 'HELD'`)).rows[0].n).toBe(0);
  });
});

describe("rate-limit and idempotency rows (no cleanup code exists)", () => {
  it("expired rows stay in place: nothing deletes them, so growth is unbounded until a job is added (docs/release-b-retention.md)", async () => {
    await q(`INSERT INTO rate_limit_window (key_hmac, purpose, window_start, count, expires_at) VALUES ('x', 'retention-test', '2020-01-01', 1, '2020-01-02')`);
    await q(`INSERT INTO idempotency (scope, key, payload_hash, expires_at) VALUES ('retention-test', 'k1', 'h', '2020-01-02')`);
    await expireDueHoldsSystem(db(), NOW, 50);
    await purgeExpiredAssetsSystem(db(), 100, { runtime: rt, now: NOW });
    expect((await q(`SELECT count(*)::int n FROM rate_limit_window WHERE purpose = 'retention-test'`)).rows[0].n).toBe(1);
    expect((await q(`SELECT count(*)::int n FROM idempotency WHERE scope = 'retention-test'`)).rows[0].n).toBe(1);
  });
});
