import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicSettings } from "../../src/db/schema";
import { AdminError } from "../../src/modules/admin/errors";
import { REQUIRED_REQUIREMENTS } from "../../src/modules/catalog/constants";
import * as catalog from "../../src/modules/catalog/service";
import * as inv from "../../src/modules/inventory/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { deactivate, makeStaff, unverify, type TestStaff } from "./helpers/admin";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertBookingFixture, insertHold, insertQuoteFixture, insertQuoteLine, insertRow } from "./helpers/release-b";

let database: TestDatabase;
let admin: TestStaff;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const NOW = new Date("2030-06-01T12:00:00Z");
const deps = { now: NOW, photoExists: async () => true };
const idep = { now: NOW };
let seq = 0;

beforeAll(async () => {
  database = await createMigratedDatabase();
  admin = await makeStaff(database);
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
});
afterAll(async () => {
  await database.drop();
});

const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected AdminError");
};

/** A published, fully approved synthetic placement (approvals valid through 2030-12-31). */
async function eligible(format: "WALL" | "SCREEN" = "WALL", validUntil = "2030-12-31") {
  const n = ++seq;
  const s = await catalog.createSite(db(), ctx(), {
    internalName: "SYNTHETIC internal",
    publicTitle: "SYNTHETIC site",
    slug: `inv-site-${n}-${randomUUID().slice(0, 6)}`,
    typeContext: "SYNTHETIC context",
    area: "SYNTHETIC Area",
    city: "SYNTHETIC City",
  });
  const common = { publicSlug: `inv-p-${n}-${randomUUID().slice(0, 6)}`, publicTitle: "SYNTHETIC placement", photoAssetRef: "placements/synthetic.jpg" };
  const p = await catalog.createPlacement(
    db(),
    ctx(),
    s.id,
    format === "WALL"
      ? { ...common, format, widthMm: 3000, heightMm: 2000 }
      : { ...common, format, resolutionWidthPx: 1920, resolutionHeightPx: 1080, orientation: "LANDSCAPE", operatingHoursSpec: { summary: "SYNTHETIC hours" }, capacity: 4 },
  );
  for (const requirementType of REQUIRED_REQUIREMENTS) {
    await catalog.upsertReadiness(db(), ctx(), s.id, { requirementType, status: "VERIFIED", validUntil }, undefined, deps);
  }
  const published = await catalog.publishPlacement(db(), ctx(), p.id, { expectedVersion: p.version, reason: "Checked documents" }, undefined, deps);
  return { siteId: s.id, placementId: p.id, version: published.placement.version };
}

const OPEN = { activeFrom: null, activeLastDay: null };
const version = async (placementId: string) => (await inv.getCapacity(db(), ctx(), placementId, idep)).placement.version;
const screen = async (placementId: string, paidCount: number, hostCount: number, extra: Record<string, unknown> = {}, d = idep) =>
  inv.setCapacity(db(), ctx(), placementId, { expectedVersion: await version(placementId), paidCount, hostCount, ...OPEN, ...extra }, undefined, d);
const wall = async (placementId: string, extra: Record<string, unknown> = {}) =>
  inv.setCapacity(db(), ctx(), placementId, { expectedVersion: await version(placementId), ...OPEN, ...extra }, undefined, idep);
const keys = async (placementId: string) => (await database.pool.query<{ unit_key: string }>(`SELECT unit_key FROM inventory_unit WHERE placement_id=$1 ORDER BY unit_key`, [placementId])).rows.map((r) => r.unit_key);
const unitRow = async (placementId: string, key: string) =>
  (await database.pool.query(`SELECT * FROM inventory_unit WHERE placement_id=$1 AND unit_key=$2`, [placementId, key])).rows[0] as { id: string; sellable: boolean; operational_state: string; version: number; active_from: string | null; active_to: string | null };

/** Direct SQL reservation fixture (B1 schema). Returns the reservation id. */
async function hold(placementId: string, key: string, start: string, end: string) {
  const f = await insertQuoteFixture(database.pool);
  const line = await insertQuoteLine(database.pool, f.quoteId, placementId);
  return insertHold(database.pool, (await unitRow(placementId, key)).id, line, start, end);
}
async function commit(placementId: string, key: string, start: string, end: string) {
  const b = await insertBookingFixture(database.pool);
  return insertRow(database.pool, "reservation", { inventory_unit_id: (await unitRow(placementId, key)).id, booking_line_id: b.bookingLineId, start_date: start, end_date: end, state: "COMMITTED" });
}

describe("authorization", () => {
  it("denies anonymous, non-staff, member-not-staff, inactive and unverified callers on every method", async () => {
    const f = await eligible("WALL");
    const nonStaff = await makeStaff(database, { asStaff: false });
    const member = await makeStaff(database, { asStaff: false });
    const org = await insertRow(database.pool, "organization", { display_name: "SYNTHETIC member org" });
    await insertRow(database.pool, "membership", { organization_id: org, user_id: member.id, role: "ADVERTISER_ADMIN", status: "ACTIVE" });
    const inactive = await makeStaff(database);
    await deactivate(database, inactive.id);
    const unverified = await makeStaff(database);
    await unverify(database, unverified.id);
    const someUnit = randomUUID();
    for (const who of [{ userId: "" }, { userId: randomUUID() }, { userId: nonStaff.id }, { userId: member.id }, { userId: inactive.id }, { userId: unverified.id }]) {
      for (const run of [
        () => inv.listInventory(db(), who),
        () => inv.getCapacity(db(), who, f.placementId),
        () => inv.setCapacity(db(), who, f.placementId, { expectedVersion: f.version, ...OPEN }),
        () => inv.updateUnit(db(), who, someUnit, { expectedVersion: 1, operationalState: "PAUSED" }),
        () => inv.listExpiringApprovals(db(), who, 30),
      ]) {
        expect((await errOf(run())).code).toBe("FORBIDDEN");
      }
    }
    expect(await keys(f.placementId)).toEqual([]);
  });
});

describe("wall and screen unit sets", () => {
  it("creates exactly one sellable WALL-1 for a wall and is idempotent on repeat", async () => {
    const f = await eligible("WALL");
    const first = await wall(f.placementId, { activeFrom: "2030-07-01", activeLastDay: "2030-12-31" });
    expect(first.changed).toBe(true);
    expect(first.created).toEqual(["WALL-1"]);
    expect(first.units).toHaveLength(1);
    expect(first.units[0]).toMatchObject({ unitKey: "WALL-1", sellable: true, operationalState: "ACTIVE", activeFrom: "2030-07-01", activeTo: "2031-01-01", activeLastDay: "2030-12-31" });
    const again = await wall(f.placementId, { activeFrom: "2030-07-01", activeLastDay: "2030-12-31" });
    expect(again.changed).toBe(false);
    expect(await keys(f.placementId)).toEqual(["WALL-1"]);
    const audits = await database.pool.query(`SELECT 1 FROM audit_event WHERE entity_id=$1 AND action='INVENTORY_CAPACITY_SET'`, [f.placementId]);
    expect(audits.rowCount).toBe(1);
  });

  it("rejects counts for a wall and requires explicit counts and dates", async () => {
    const f = await eligible("WALL");
    const bad = await errOf(inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: f.version, paidCount: 2, ...OPEN }, undefined, idep));
    expect(bad.code).toBe("VALIDATION_ERROR");
    expect(bad.fields).toHaveProperty("paidCount");
    const noDates = await errOf(inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: f.version }, undefined, idep));
    expect(Object.keys(noDates.fields ?? {})).toEqual(expect.arrayContaining(["activeFrom", "activeLastDay"]));
    const s = await eligible("SCREEN");
    const noCounts = await errOf(inv.setCapacity(db(), ctx(), s.placementId, { expectedVersion: s.version, ...OPEN }, undefined, idep));
    expect(Object.keys(noCounts.fields ?? {})).toEqual(expect.arrayContaining(["paidCount", "hostCount"]));
    const tooMany = await errOf(inv.setCapacity(db(), ctx(), s.placementId, { expectedVersion: s.version, paidCount: 99, hostCount: 0, ...OPEN }, undefined, idep));
    expect(tooMany.code).toBe("VALIDATION_ERROR");
    expect(await keys(f.placementId)).toEqual([]);
    expect(await keys(s.placementId)).toEqual([]);
  });

  it("creates N sellable paid and M non-sellable host units for a screen", async () => {
    const f = await eligible("SCREEN");
    const r = await screen(f.placementId, 4, 2);
    expect(r.created).toEqual(["PAID-01", "PAID-02", "PAID-03", "PAID-04", "HOST-01", "HOST-02"]);
    expect(await keys(f.placementId)).toEqual(["HOST-01", "HOST-02", "PAID-01", "PAID-02", "PAID-03", "PAID-04"]);
    const rows = (await database.pool.query<{ unit_key: string; sellable: boolean }>(`SELECT unit_key, sellable FROM inventory_unit WHERE placement_id=$1`, [f.placementId])).rows;
    for (const row of rows) expect(row.sellable).toBe(row.unit_key.startsWith("PAID-"));
    const host = await unitRow(f.placementId, "HOST-01");
    expect((await errOf(inv.updateUnit(db(), ctx(), host.id, { expectedVersion: host.version, sellable: true }, undefined, idep))).code).toBe("VALIDATION_ERROR");
    await expectPgError(database.pool.query(`UPDATE inventory_unit SET sellable = true WHERE id=$1`, [host.id]), PG.check, "inventory_unit_host_not_sellable_check");
  });

  it("allows zero host units as an explicit answer", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 2, 0);
    expect(await keys(f.placementId)).toEqual(["PAID-01", "PAID-02"]);
  });
});

describe("eligibility gate", () => {
  it("creates no units for a draft placement and lists the missing items", async () => {
    const s = await catalog.createSite(db(), ctx(), { internalName: "SYNTHETIC", publicTitle: "SYNTHETIC", slug: `inv-draft-${randomUUID().slice(0, 8)}`, typeContext: "SYNTHETIC", area: "A", city: "C" });
    const p = await catalog.createPlacement(db(), ctx(), s.id, { format: "WALL", publicSlug: `inv-draft-${randomUUID().slice(0, 8)}`, publicTitle: "SYNTHETIC", widthMm: 1000, heightMm: 1000 });
    const e = await errOf(inv.setCapacity(db(), ctx(), p.id, { expectedVersion: p.version, ...OPEN }, undefined, idep));
    expect(e.code).toBe("INVENTORY_BLOCKED");
    expect(e.status).toBe(409);
    expect(Object.keys(e.fields ?? {})).toEqual(expect.arrayContaining(["placement", "site", "readiness.RIGHTS"]));
    expect(await keys(p.id)).toEqual([]);
  });

  it("blocks new units when an approval has expired", async () => {
    const f = await eligible("WALL", "2030-06-30");
    const e = await errOf(inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: f.version, ...OPEN }, undefined, { now: new Date("2030-07-01T00:00:00Z") }));
    expect(e.code).toBe("INVENTORY_BLOCKED");
    expect(Object.keys(e.fields ?? {}).some((k) => k.startsWith("readiness."))).toBe(true);
    expect(await keys(f.placementId)).toEqual([]);
    expect((await inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: f.version, ...OPEN }, undefined, { now: new Date("2030-06-30T23:00:00Z") })).changed).toBe(true);
  });

  it("blocks new units and increases after a revoked approval or a paused placement, but still allows reductions", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 3, 1);
    const site = await database.pool.query<{ site_id: string }>(`SELECT site_id FROM placement WHERE id=$1`, [f.placementId]);
    const rights = await database.pool.query<{ version: number }>(`SELECT version FROM readiness_record WHERE site_id=$1 AND requirement_type='RIGHTS' AND status='VERIFIED'`, [site.rows[0]!.site_id]);
    await catalog.upsertReadiness(db(), ctx(), site.rows[0]!.site_id, { requirementType: "RIGHTS", status: "REVOKED", expectedVersion: rights.rows[0]!.version }, undefined, deps);
    expect(await inv.isPlacementEligibleForCommitments(db(), f.placementId, NOW)).toBe(false);
    const inc = await errOf(screen(f.placementId, 5, 1));
    expect(inc.code).toBe("INVENTORY_BLOCKED");
    expect(await keys(f.placementId)).toHaveLength(4);
    const dec = await screen(f.placementId, 2, 1);
    expect(dec.retired).toEqual(["PAID-03"]);
    const paid2 = await unitRow(f.placementId, "PAID-02");
    // Shrinking the window is a reduction, so it is allowed while the placement is ineligible.
    await inv.updateUnit(db(), ctx(), paid2.id, { expectedVersion: paid2.version, activeFrom: null, activeLastDay: "2030-09-30" }, undefined, idep);
    const retired = await unitRow(f.placementId, "PAID-03");
    expect((await errOf(inv.updateUnit(db(), ctx(), retired.id, { expectedVersion: retired.version, operationalState: "ACTIVE", sellable: true }, undefined, idep))).code).toBe("INVENTORY_BLOCKED");
  });
});

describe("increase and decrease", () => {
  it("keeps keys stable: retire, never renumber, reactivate before creating", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 2, 1);
    const before = await unitRow(f.placementId, "PAID-01");
    await screen(f.placementId, 4, 1);
    expect(await keys(f.placementId)).toEqual(["HOST-01", "PAID-01", "PAID-02", "PAID-03", "PAID-04"]);
    const down = await screen(f.placementId, 2, 0);
    expect([...down.retired].sort()).toEqual(["HOST-01", "PAID-03", "PAID-04"]);
    expect(await keys(f.placementId)).toHaveLength(5);
    expect((await unitRow(f.placementId, "PAID-03"))).toMatchObject({ operational_state: "RETIRED", sellable: false });
    expect((await unitRow(f.placementId, "PAID-01")).id).toBe(before.id);
    const up = await screen(f.placementId, 3, 1);
    expect([...up.reactivated].sort()).toEqual(["HOST-01", "PAID-03"]);
    expect(up.created).toEqual([]);
    expect(await keys(f.placementId)).toHaveLength(5);
    expect(await unitRow(f.placementId, "PAID-03")).toMatchObject({ operational_state: "ACTIVE", sellable: true });
    expect(await unitRow(f.placementId, "HOST-01")).toMatchObject({ operational_state: "ACTIVE", sellable: false });
    expect(await unitRow(f.placementId, "PAID-04")).toMatchObject({ operational_state: "RETIRED" });
  });

  it("rejects a stale expectedVersion", async () => {
    const f = await eligible("WALL");
    expect((await errOf(inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: f.version + 5, ...OPEN }, undefined, idep))).code).toBe("VERSION_CONFLICT");
    await wall(f.placementId);
    const u = await unitRow(f.placementId, "WALL-1");
    expect((await errOf(inv.updateUnit(db(), ctx(), u.id, { expectedVersion: u.version + 1, operationalState: "PAUSED" }, undefined, idep))).code).toBe("VERSION_CONFLICT");
  });

  it("conflicts a second capacity save made from the same loaded version", async () => {
    const f = await eligible("SCREEN");
    const v = await version(f.placementId);
    const save = (n: number) => inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: v, paidCount: n, hostCount: 0, ...OPEN }, undefined, idep);
    await save(2);
    expect(await version(f.placementId)).toBe(v + 1);
    expect((await errOf(save(3))).code).toBe("VERSION_CONFLICT");
    expect(await keys(f.placementId)).toEqual(["PAID-01", "PAID-02"]);
    // A no-op save changes nothing, so it does not bump the version.
    await screen(f.placementId, 2, 0);
    expect(await version(f.placementId)).toBe(v + 1);
  });

  it("updates one unit's state and window and bumps its version", async () => {
    const f = await eligible("WALL");
    await wall(f.placementId);
    const u = await unitRow(f.placementId, "WALL-1");
    const paused = await inv.updateUnit(db(), ctx(), u.id, { expectedVersion: u.version, operationalState: "PAUSED" }, undefined, idep);
    expect(paused).toMatchObject({ operationalState: "PAUSED", version: u.version + 1 });
    const windowed = await inv.updateUnit(db(), ctx(), u.id, { expectedVersion: paused.version, operationalState: "ACTIVE", activeFrom: "2030-07-01", activeLastDay: "2030-07-31" }, undefined, idep);
    expect(windowed).toMatchObject({ activeFrom: "2030-07-01", activeTo: "2030-08-01", activeLastDay: "2030-07-31" });
    const same = await inv.updateUnit(db(), ctx(), u.id, { expectedVersion: windowed.version, operationalState: "ACTIVE" }, undefined, idep);
    expect(same.version).toBe(windowed.version);
  });
});

describe("refusals with active reservations", () => {
  async function withHold() {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 3, 1, { activeFrom: "2031-01-01", activeLastDay: "2031-12-31" });
    await hold(f.placementId, "PAID-03", "2031-03-01", "2031-03-08");
    return f;
  }

  it("refuses reducing capacity over a HELD reservation and changes nothing", async () => {
    const f = await withHold();
    const e = await errOf(screen(f.placementId, 2, 1, { activeFrom: "2031-01-01", activeLastDay: "2031-12-31" }));
    expect(e.code).toBe("RESERVATION_CONFLICT");
    expect(e.fields).toEqual({ "PAID-03": "1 active reservation" });
    expect(await unitRow(f.placementId, "PAID-03")).toMatchObject({ operational_state: "ACTIVE", sellable: true });
    const ok = await screen(f.placementId, 3, 0, { activeFrom: "2031-01-01", activeLastDay: "2031-12-31" });
    expect(ok.retired).toEqual(["HOST-01"]);
  });

  it("refuses deactivating, making non-sellable and shrinking the window over HELD and COMMITTED reservations", async () => {
    const f = await withHold();
    await commit(f.placementId, "PAID-01", "2031-06-01", "2031-06-15");
    for (const [key, bad] of [
      ["PAID-03", { operationalState: "PAUSED" }],
      ["PAID-03", { operationalState: "RETIRED" }],
      ["PAID-03", { sellable: false }],
      ["PAID-03", { activeFrom: "2031-03-02", activeLastDay: "2031-12-31" }],
      ["PAID-01", { operationalState: "PAUSED" }],
      ["PAID-01", { sellable: false }],
      ["PAID-01", { activeFrom: "2031-01-01", activeLastDay: "2031-06-13" }],
    ] as const) {
      const u = await unitRow(f.placementId, key);
      const e = await errOf(inv.updateUnit(db(), ctx(), u.id, { expectedVersion: u.version, ...bad }, undefined, idep));
      expect(e.code, `${key} ${JSON.stringify(bad)}`).toBe("RESERVATION_CONFLICT");
      expect(await unitRow(f.placementId, key)).toMatchObject({ version: u.version, operational_state: "ACTIVE", sellable: true });
    }
    // Shrinks that still cover the reservation, and units without reservations, are fine.
    const p3 = await unitRow(f.placementId, "PAID-03");
    await inv.updateUnit(db(), ctx(), p3.id, { expectedVersion: p3.version, activeFrom: "2031-03-01", activeLastDay: "2031-03-07" }, undefined, idep);
    const p2 = await unitRow(f.placementId, "PAID-02");
    await inv.updateUnit(db(), ctx(), p2.id, { expectedVersion: p2.version, operationalState: "PAUSED" }, undefined, idep);
  });

  it("refuses a capacity window change that shrinks past a reservation", async () => {
    const f = await withHold();
    const e = await errOf(screen(f.placementId, 3, 1, { activeFrom: "2031-01-01", activeLastDay: "2031-02-28" }));
    expect(e.code).toBe("RESERVATION_CONFLICT");
    expect(Object.keys(e.fields ?? {})).toEqual(["PAID-03"]);
  });

  it("does not let a released, expired or wholly past reservation block a change", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 2, 0);
    const id = await hold(f.placementId, "PAID-02", "2031-03-01", "2031-03-08");
    await database.pool.query(`UPDATE reservation SET state='RELEASED' WHERE id=$1`, [id]);
    await commit(f.placementId, "PAID-02", "2020-03-01", "2020-03-08");
    expect((await screen(f.placementId, 1, 0)).retired).toEqual(["PAID-02"]);
  });

  it("the database trigger refuses the same changes for any other writer", async () => {
    const f = await withHold();
    const u = await unitRow(f.placementId, "PAID-03");
    for (const sql of [
      `UPDATE inventory_unit SET sellable=false WHERE id=$1`,
      `UPDATE inventory_unit SET operational_state='PAUSED' WHERE id=$1`,
      `UPDATE inventory_unit SET operational_state='RETIRED', sellable=false WHERE id=$1`,
      `UPDATE inventory_unit SET active_to='2031-03-05' WHERE id=$1`,
      `UPDATE inventory_unit SET active_from='2031-03-02' WHERE id=$1`,
    ]) {
      await expectPgError(database.pool.query(sql, [u.id]), PG.integrity);
    }
    await expect(database.pool.query(`UPDATE inventory_unit SET sellable=false WHERE id=$1`, [u.id])).rejects.toThrow(/active reservations/);
    // Allowed: widen, unrelated windows, and any change on a unit without reservations.
    await database.pool.query(`UPDATE inventory_unit SET active_to='2032-06-01', active_from=NULL WHERE id=$1`, [u.id]);
    const other = await unitRow(f.placementId, "PAID-01");
    await database.pool.query(`UPDATE inventory_unit SET sellable=false WHERE id=$1`, [other.id]);
    // Once the reservation is released the unit can be changed.
    await database.pool.query(`UPDATE reservation SET state='RELEASED' WHERE inventory_unit_id=$1`, [u.id]);
    await database.pool.query(`UPDATE inventory_unit SET sellable=false, operational_state='PAUSED' WHERE id=$1`, [u.id]);
  });

  it("the trigger refuses PAUSED to RETIRED while an active reservation exists", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 1, 0);
    const u = await unitRow(f.placementId, "PAID-01");
    await hold(f.placementId, "PAID-01", "2031-03-01", "2031-03-08");
    // Reach "already PAUSED with an active reservation" by bypassing triggers on one session (test setup only).
    const c = await database.pool.connect();
    try {
      await c.query(`SET session_replication_role = replica`);
      await c.query(`UPDATE inventory_unit SET operational_state='PAUSED' WHERE id=$1`, [u.id]);
      await c.query(`SET session_replication_role = DEFAULT`);
    } finally {
      c.release();
    }
    await expectPgError(database.pool.query(`UPDATE inventory_unit SET operational_state='RETIRED' WHERE id=$1`, [u.id]), PG.integrity);
    expect(await unitRow(f.placementId, "PAID-01")).toMatchObject({ operational_state: "PAUSED" });
  });

  it("a HELD reservation whose hold lapsed but is not yet swept still blocks changes", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 1, 0);
    const id = await hold(f.placementId, "PAID-01", "2031-03-01", "2031-03-08");
    await database.pool.query(`UPDATE reservation SET hold_expires_at = now() - interval '1 day' WHERE id=$1`, [id]);
    const u = await unitRow(f.placementId, "PAID-01");
    expect((await errOf(inv.updateUnit(db(), ctx(), u.id, { expectedVersion: u.version, operationalState: "PAUSED" }, undefined, idep))).code).toBe("RESERVATION_CONFLICT");
    await expectPgError(database.pool.query(`UPDATE inventory_unit SET sellable=false WHERE id=$1`, [u.id]), PG.integrity);
  });

  it("the trigger waits for an in-flight reservation and then refuses (row lock race)", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 1, 0);
    const u = await unitRow(f.placementId, "PAID-01");
    const fx = await insertQuoteFixture(database.pool);
    const line = await insertQuoteLine(database.pool, fx.quoteId, f.placementId);
    const a = await database.pool.connect();
    const b = await database.pool.connect();
    try {
      await a.query("BEGIN");
      await a.query(`INSERT INTO reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) VALUES ($1,$2,'2031-04-01','2031-04-08','HELD', now() + interval '1 day')`, [u.id, line]);
      const racing = b.query(`UPDATE inventory_unit SET sellable=false WHERE id=$1`, [u.id]).then(
        () => "succeeded",
        (e: { code?: string }) => e.code ?? "unknown",
      );
      await new Promise((r) => setTimeout(r, 400));
      await a.query("COMMIT");
      expect(await racing).toBe("23000");
    } finally {
      a.release();
      b.release();
    }
    expect(await unitRow(f.placementId, "PAID-01")).toMatchObject({ sellable: true });
  });

  it("never deletes a unit with reservation history", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 2, 0);
    const id = await hold(f.placementId, "PAID-01", "2031-03-01", "2031-03-08");
    const u = await unitRow(f.placementId, "PAID-01");
    await expectPgError(database.pool.query(`DELETE FROM inventory_unit WHERE id=$1`, [u.id]), PG.restrict);
    await database.pool.query(`UPDATE reservation SET state='RELEASED' WHERE id=$1`, [id]);
    await expectPgError(database.pool.query(`DELETE FROM inventory_unit WHERE id=$1`, [u.id]), PG.restrict);
    await screen(f.placementId, 1, 0);
    expect(await keys(f.placementId)).toEqual(["PAID-01", "PAID-02"]);
  });
});

describe("concurrency", () => {
  it("lets exactly one of several saves from the same version win", async () => {
    const f = await eligible("SCREEN");
    const v = await version(f.placementId);
    const run = (n: number) => inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: v, paidCount: n, hostCount: 1, ...OPEN }, undefined, idep);
    const results = await Promise.allSettled([run(3), run(5), run(3), run(2), run(5), run(4)]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(1);
    for (const r of results) if (r.status === "rejected") expect((r.reason as AdminError).code).toBe("VERSION_CONFLICT");
    expect(await version(f.placementId)).toBe(v + 1);
  });

  it("serializes concurrent set-capacity calls that retry on conflict, without duplicate unit keys", async () => {
    const f = await eligible("SCREEN");
    const run = async (n: number) => {
      for (;;) {
        try {
          return await inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: await version(f.placementId), paidCount: n, hostCount: 1, ...OPEN }, undefined, idep);
        } catch (e) {
          if ((e as AdminError).code !== "VERSION_CONFLICT") throw e;
        }
      }
    };
    await Promise.all([run(3), run(5), run(3), run(2), run(5), run(4)]);
    const rows = (await database.pool.query<{ unit_key: string; n: number }>(`SELECT unit_key, count(*)::int AS n FROM inventory_unit WHERE placement_id=$1 GROUP BY unit_key`, [f.placementId])).rows;
    expect(rows.every((r) => r.n === 1)).toBe(true);
    const active = (await database.pool.query(`SELECT unit_key FROM inventory_unit WHERE placement_id=$1 AND operational_state='ACTIVE' AND sellable`, [f.placementId])).rowCount;
    expect([2, 3, 4, 5]).toContain(active);
  });

  it("updateUnit racing setCapacity on the same unit neither deadlocks nor corrupts state", async () => {
    for (let i = 0; i < 5; i++) {
      const f = await eligible("SCREEN");
      await screen(f.placementId, 3, 0);
      const u = await unitRow(f.placementId, "PAID-03");
      const v = await version(f.placementId);
      const results = await Promise.allSettled([
        inv.updateUnit(db(), ctx(), u.id, { expectedVersion: u.version, operationalState: "PAUSED" }, undefined, idep),
        inv.setCapacity(db(), ctx(), f.placementId, { expectedVersion: v, paidCount: 2, hostCount: 0, ...OPEN }, undefined, idep),
      ]);
      for (const r of results) if (r.status === "rejected") expect(["VERSION_CONFLICT"]).toContain((r.reason as AdminError).code);
      const after = await unitRow(f.placementId, "PAID-03");
      expect(["PAUSED", "RETIRED"]).toContain(after.operational_state);
      expect(await keys(f.placementId)).toEqual(["PAID-01", "PAID-02", "PAID-03"]);
    }
  });
});

describe("audit", () => {
  it("records capacity changes with allowlisted, PII free metadata", async () => {
    const f = await eligible("SCREEN");
    await screen(f.placementId, 2, 1, { activeFrom: "2030-07-01", activeLastDay: "2030-12-31" });
    const u = await unitRow(f.placementId, "PAID-01");
    await inv.updateUnit(db(), ctx(), u.id, { expectedVersion: u.version, operationalState: "PAUSED" }, "req_test", idep);
    const rows = (await database.pool.query<{ action: string; actor_id: string; metadata: Record<string, unknown> }>(`SELECT action, actor_id, metadata FROM audit_event WHERE action LIKE 'INVENTORY_%' AND (entity_id=$1 OR entity_id=$2) ORDER BY occurred_at`, [f.placementId, u.id])).rows;
    expect(rows.map((r) => r.action)).toEqual(["INVENTORY_CAPACITY_SET", "INVENTORY_UNIT_UPDATED"]);
    expect(rows.every((r) => r.actor_id === admin.id)).toBe(true);
    expect(rows[0]!.metadata).toMatchObject({ format: "SCREEN", paidCount: 2, hostCount: 1, created: 3, activeFrom: "2030-07-01", activeTo: "2031-01-01" });
    expect(rows[1]!.metadata).toMatchObject({ unitKey: "PAID-01", fields: "operationalState", operationalState: "PAUSED" });
    for (const r of rows) {
      for (const value of Object.values(r.metadata)) expect(["string", "number", "boolean"]).toContain(typeof value);
      expect(JSON.stringify(r.metadata)).not.toMatch(/@|SYNTHETIC|PRIVATE/i);
    }
  });
});

describe("eligibility query and expiring approvals", () => {
  it("isPlacementEligibleForCommitments fails closed", async () => {
    const f = await eligible("WALL", "2030-06-30");
    expect(await inv.isPlacementEligibleForCommitments(db(), f.placementId, NOW)).toBe(true);
    expect(await inv.isPlacementEligibleForCommitments(db(), f.placementId, new Date("2030-06-30T23:59:59.998Z"))).toBe(true);
    expect(await inv.isPlacementEligibleForCommitments(db(), f.placementId, new Date("2030-07-01T00:00:00Z"))).toBe(false);
    expect(await inv.isPlacementEligibleForCommitments(db(), randomUUID(), NOW)).toBe(false);
    expect(await inv.isPlacementEligibleForCommitments(db(), "not-a-uuid", NOW)).toBe(false);
    await catalog.unpublishPlacement(db(), ctx(), f.placementId, { action: "pause", expectedVersion: f.version, reason: "Paused for test" });
    expect(await inv.isPlacementEligibleForCommitments(db(), f.placementId, NOW)).toBe(false);
  });

  it("is false for draft, archived and unknown-validity approvals", async () => {
    const f = await eligible("WALL");
    await database.pool.query(`UPDATE readiness_record SET valid_until = NULL, no_expiry = false, status='PENDING', verified_by=NULL, verified_at=NULL WHERE site_id=$1 AND requirement_type='SAFETY'`, [f.siteId]);
    expect(await inv.isPlacementEligibleForCommitments(db(), f.placementId, NOW)).toBe(false);
    const g = await eligible("WALL");
    await catalog.unpublishPlacement(db(), ctx(), g.placementId, { action: "archive", expectedVersion: g.version, reason: "Archived for test" });
    expect(await inv.isPlacementEligibleForCommitments(db(), g.placementId, NOW)).toBe(false);
  });

  it("lists approvals expiring within N days, soonest first, excluding expired and no-expiry", async () => {
    const f = await eligible("WALL", "2031-03-20");
    const list = await inv.approvalsExpiringWithin(db(), 30, new Date("2031-03-01T00:00:00Z"));
    const mine = list.filter((a) => a.siteId === f.siteId);
    expect(mine).toHaveLength(REQUIRED_REQUIREMENTS.length);
    expect(mine[0]!.placementIds).toEqual([f.placementId]);
    expect((await inv.approvalsExpiringWithin(db(), 5, new Date("2031-03-01T00:00:00Z"))).filter((a) => a.siteId === f.siteId)).toHaveLength(0);
    expect((await inv.approvalsExpiringWithin(db(), 30, new Date("2031-03-21T00:00:00Z"))).filter((a) => a.siteId === f.siteId)).toHaveLength(0);
    expect((await errOf(inv.approvalsExpiringWithin(db(), 0))).code).toBe("VALIDATION_ERROR");
    expect((await inv.listExpiringApprovals(db(), ctx(), 30, { now: new Date("2031-03-01T00:00:00Z") })).length).toBeGreaterThan(0);
  });
});
