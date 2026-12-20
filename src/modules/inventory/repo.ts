import "server-only";
import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { inventoryUnit, placement, readinessRecord, reservation, site } from "@/db/schema";
import { loadRecords } from "@/modules/catalog/service";
import type { CommitmentGateInput } from "./eligibility";
import type { ActiveReservation, ExpiringApproval, UnitRecord } from "./types";

const unitColumns = {
  id: inventoryUnit.id,
  placementId: inventoryUnit.placementId,
  unitKey: inventoryUnit.unitKey,
  sellable: inventoryUnit.sellable,
  activeFrom: inventoryUnit.activeFrom,
  activeTo: inventoryUnit.activeTo,
  operationalState: inventoryUnit.operationalState,
  version: inventoryUnit.version,
};

/** Locks the placement row so concurrent capacity edits of one placement run one after another. */
export async function lockPlacement(tx: DbExecutor, id: string) {
  const [row] = await tx.select().from(placement).where(eq(placement.id, id)).for("update").limit(1);
  return row ?? null;
}

/** Marks the placement as changed so stale capacity and catalog editor pages conflict. Caller holds the row lock. */
export async function bumpPlacementVersion(tx: DbExecutor, id: string) {
  await tx.update(placement).set({ version: sql`${placement.version} + 1`, updatedAt: sql`now()` }).where(eq(placement.id, id));
}

export async function findPlacement(executor: DbExecutor, id: string) {
  const [row] = await executor.select().from(placement).where(eq(placement.id, id)).limit(1);
  return row ?? null;
}

export async function listUnits(executor: DbExecutor, placementId: string, lock = false): Promise<UnitRecord[]> {
  const q = executor.select(unitColumns).from(inventoryUnit).where(eq(inventoryUnit.placementId, placementId)).orderBy(asc(inventoryUnit.unitKey));
  return lock ? await q.for("update") : await q;
}

export async function findUnitForUpdate(tx: DbExecutor, id: string): Promise<UnitRecord | null> {
  const [row] = await tx.select(unitColumns).from(inventoryUnit).where(eq(inventoryUnit.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function unitPlacement(executor: DbExecutor, id: string): Promise<Array<{ placementId: string }>> {
  return executor.select({ placementId: inventoryUnit.placementId }).from(inventoryUnit).where(eq(inventoryUnit.id, id)).limit(1);
}

/** HELD and COMMITTED reservations that are not wholly in the past (end date after today), keyed by unit. */
export async function activeReservations(executor: DbExecutor, unitIds: string[], today: string): Promise<Map<string, ActiveReservation[]>> {
  const out = new Map<string, ActiveReservation[]>();
  if (unitIds.length === 0) return out;
  const rows = await executor
    .select({ unitId: reservation.inventoryUnitId, startDate: reservation.startDate, endDate: reservation.endDate })
    .from(reservation)
    .where(and(inArray(reservation.inventoryUnitId, unitIds), inArray(reservation.state, ["HELD", "COMMITTED"]), gt(reservation.endDate, today)));
  for (const r of rows) out.set(r.unitId, [...(out.get(r.unitId) ?? []), r]);
  return out;
}

export async function insertUnits(tx: DbExecutor, rows: Array<{ placementId: string; unitKey: string; sellable: boolean; activeFrom: string | null; activeTo: string | null }>): Promise<UnitRecord[]> {
  if (rows.length === 0) return [];
  return await tx.insert(inventoryUnit).values(rows).returning(unitColumns);
}

export async function updateUnitRow(tx: DbExecutor, unit: UnitRecord, patch: Partial<Pick<UnitRecord, "sellable" | "operationalState" | "activeFrom" | "activeTo">>): Promise<UnitRecord | null> {
  const [row] = await tx
    .update(inventoryUnit)
    .set({ ...patch, version: sql`${inventoryUnit.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(inventoryUnit.id, unit.id), eq(inventoryUnit.version, unit.version)))
    .returning(unitColumns);
  return row ?? null;
}

/** Loads everything the pure commitment gate needs. Null when the placement or its site does not exist. */
export async function loadGateInput(executor: DbExecutor, placementId: string, now: Date): Promise<CommitmentGateInput | null> {
  const [p] = await executor.select().from(placement).where(eq(placement.id, placementId)).limit(1);
  if (!p) return null;
  const [s] = await executor.select().from(site).where(eq(site.id, p.siteId)).limit(1);
  if (!s) return null;
  const records = await loadRecords(executor, s.id, p.id);
  return {
    site: { publicTitle: s.publicTitle, area: s.area, city: s.city, state: s.state, publishedAt: s.publishedAt },
    placement: {
      format: p.format,
      publicSlug: p.publicSlug,
      publicTitle: p.publicTitle,
      photoAssetRef: p.photoAssetRef,
      widthMm: p.widthMm,
      heightMm: p.heightMm,
      resolutionWidthPx: p.resolutionWidthPx,
      resolutionHeightPx: p.resolutionHeightPx,
      orientation: p.orientation,
      operatingHoursSpec: p.operatingHoursSpec,
      capacity: p.capacity,
      state: p.state,
      publishedAt: p.publishedAt,
      readinessVerifiedAt: p.readinessVerifiedAt,
      readinessValidUntil: p.readinessValidUntil,
    },
    placementId: p.id,
    records,
    now,
  };
}

/**
 * Verified approvals that expire after `now` and no later than `now + days`, with the live placements they
 * carry. A site level record carries every live placement of the site. Soonest first.
 */
export async function expiringApprovals(executor: DbExecutor, now: Date, days: number): Promise<ExpiringApproval[]> {
  const until = new Date(now.getTime() + days * 86_400_000);
  const rows = await executor
    .select({
      siteId: readinessRecord.siteId,
      siteTitle: site.publicTitle,
      placementId: readinessRecord.placementId,
      requirementType: readinessRecord.requirementType,
      validUntil: readinessRecord.validUntil,
    })
    .from(readinessRecord)
    .innerJoin(site, eq(site.id, readinessRecord.siteId))
    .where(and(eq(readinessRecord.status, "VERIFIED"), eq(readinessRecord.noExpiry, false), gt(readinessRecord.validUntil, now), lte(readinessRecord.validUntil, until)))
    .orderBy(asc(readinessRecord.validUntil), asc(readinessRecord.id));
  if (rows.length === 0) return [];
  const siteIds = [...new Set(rows.map((r) => r.siteId))];
  const live = await executor.select({ id: placement.id, siteId: placement.siteId }).from(placement).where(and(inArray(placement.siteId, siteIds), eq(placement.state, "READY")));
  return rows.map((r) => ({
    siteId: r.siteId,
    siteTitle: r.siteTitle,
    placementId: r.placementId,
    requirementType: r.requirementType,
    validUntil: r.validUntil as Date,
    placementIds: live.filter((l) => l.siteId === r.siteId && (r.placementId === null || r.placementId === l.id)).map((l) => l.id),
  }));
}

/** Placements with their unit counts, for the editor index. */
export async function listPlacementOverview(executor: DbExecutor) {
  const rows = await executor
    .select({
      placementId: placement.id,
      slug: placement.publicSlug,
      title: placement.publicTitle,
      format: placement.format,
      state: placement.state,
      siteId: site.id,
      siteTitle: site.publicTitle,
      readinessValidUntil: placement.readinessValidUntil,
    })
    .from(placement)
    .innerJoin(site, eq(site.id, placement.siteId))
    .orderBy(asc(site.publicTitle), asc(placement.publicSlug));
  const units = await executor
    .select({ placementId: inventoryUnit.placementId, unitKey: inventoryUnit.unitKey, sellable: inventoryUnit.sellable, operationalState: inventoryUnit.operationalState })
    .from(inventoryUnit);
  return rows.map((r) => {
    const own = units.filter((u) => u.placementId === r.placementId);
    const live = own.filter((u) => u.operationalState !== "RETIRED");
    return { ...r, paidUnits: live.filter((u) => u.sellable).length, hostUnits: live.filter((u) => u.unitKey.startsWith("HOST-")).length, totalUnits: own.length };
  });
}

