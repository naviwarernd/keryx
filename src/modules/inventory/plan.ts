import type { ActiveReservation, OperationalState, UnitKind, UnitRecord, Window } from "./types";

/** WALL-1, PAID-01..NN, HOST-01..MM. Keys are stable: a number is never reused for another unit. */
export function unitKey(kind: UnitKind, n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 99) throw new RangeError("unit number out of range");
  return kind === "WALL" ? "WALL-1" : `${kind}-${String(n).padStart(2, "0")}`;
}

export function parseUnitKey(key: string): { kind: UnitKind; n: number } | null {
  const m = /^(WALL|PAID|HOST)-([0-9]{1,2})$/.exec(key);
  return m ? { kind: m[1] as UnitKind, n: Number(m[2]) } : null;
}

export const unitKind = (key: string): UnitKind | null => parseUnitKey(key)?.kind ?? null;

const windowOf = (u: Pick<UnitRecord, "activeFrom" | "activeTo">): Window => ({ from: u.activeFrom, to: u.activeTo });

export const sameWindow = (a: Window, b: Window): boolean => a.from === b.from && a.to === b.to;

/** True when [start, end) lies inside the window. */
export function windowCovers(w: Window, start: string, end: string): boolean {
  return (w.from === null || start >= w.from) && (w.to === null || end <= w.to);
}

/** True when `next` makes the unit available on any date it was not available before. */
export function windowWidens(prev: Window, next: Window): boolean {
  const earlier = next.from === null ? prev.from !== null : prev.from !== null && next.from < prev.from;
  const later = next.to === null ? prev.to !== null : prev.to !== null && next.to > prev.to;
  return earlier || later;
}

const usable = (u: { sellable: boolean; operationalState: OperationalState }): boolean => u.sellable && u.operationalState === "ACTIVE";

/**
 * Whether the target state of a unit cannot honour an active reservation: the unit stops being sellable
 * and active, or the reservation falls outside the new window. Mirrors the inventory_unit trigger.
 */
export function reservationConflicts(after: Pick<UnitRecord, "sellable" | "operationalState" | "activeFrom" | "activeTo">, reservations: ActiveReservation[]): ActiveReservation[] {
  if (!usable(after)) return reservations;
  return reservations.filter((r) => !windowCovers(windowOf(after), r.startDate, r.endDate));
}

export type UnitPatch = Partial<Pick<UnitRecord, "sellable" | "operationalState" | "activeFrom" | "activeTo">>;
export type PlannedChange = { unit: UnitRecord; patch: UnitPatch; after: UnitRecord };

export type CapacityPlan = {
  create: Array<{ unitKey: string; sellable: boolean }>;
  changes: PlannedChange[];
  /** Keys that move to RETIRED. */
  retire: string[];
  reactivate: string[];
  windowUpdated: string[];
  /** True when anything adds or widens availability (needs the eligibility gate). */
  increases: boolean;
};

/** True when moving from `before` to `after` adds availability. */
export function increasesAvailability(before: UnitRecord, after: UnitRecord): boolean {
  if (!usable(before) && usable(after)) return true;
  if (before.operationalState !== "ACTIVE" && after.operationalState === "ACTIVE") return true;
  if (!before.sellable && after.sellable) return true;
  return windowWidens(windowOf(before), windowOf(after));
}

/**
 * Pure capacity plan. The desired set is one WALL-1, or PAID-01..PAID-NN (sellable) plus HOST-01..HOST-MM
 * (never sellable). Existing desired units that were RETIRED come back before any new key is used, units
 * beyond the count are retired (never deleted, never renumbered), and the window is applied to the
 * desired units. Operational states other than RETIRED are staff choices and are left alone.
 */
export function planCapacity(input: { format: "WALL" | "SCREEN"; existing: UnitRecord[]; paid: number; host: number; window: Window }): CapacityPlan {
  const { existing, window } = input;
  const desired = new Map<string, boolean>();
  if (input.format === "WALL") desired.set(unitKey("WALL", 1), true);
  else {
    for (let i = 1; i <= input.paid; i++) desired.set(unitKey("PAID", i), true);
    for (let i = 1; i <= input.host; i++) desired.set(unitKey("HOST", i), false);
  }
  const byKey = new Map(existing.map((u) => [u.unitKey, u]));
  const plan: CapacityPlan = { create: [], changes: [], retire: [], reactivate: [], windowUpdated: [], increases: false };

  for (const [key, sellable] of desired) {
    const unit = byKey.get(key);
    if (!unit) {
      plan.create.push({ unitKey: key, sellable });
      plan.increases = true;
      continue;
    }
    const patch: UnitPatch = {};
    if (unit.operationalState === "RETIRED") {
      patch.operationalState = "ACTIVE";
      patch.sellable = sellable;
      plan.reactivate.push(key);
    }
    if (!sameWindow(windowOf(unit), window)) {
      patch.activeFrom = window.from;
      patch.activeTo = window.to;
      plan.windowUpdated.push(key);
    }
    if (Object.keys(patch).length) plan.changes.push({ unit, patch, after: { ...unit, ...patch } });
  }
  for (const unit of existing) {
    if (desired.has(unit.unitKey) || unit.operationalState === "RETIRED") continue;
    const patch: UnitPatch = { operationalState: "RETIRED", sellable: false };
    plan.retire.push(unit.unitKey);
    plan.changes.push({ unit, patch, after: { ...unit, ...patch } });
  }
  if (plan.changes.some((c) => increasesAvailability(c.unit, c.after))) plan.increases = true;
  return plan;
}
