import { describe, expect, it } from "vitest";
import { accraToday, exclusiveToLastDay, isValidDateString, lastDayToExclusive } from "./dates";
import { evaluateCommitmentGate, isEligible, type CommitmentGateInput } from "./eligibility";
import { increasesAvailability, parseUnitKey, planCapacity, reservationConflicts, unitKey, windowCovers, windowWidens } from "./plan";
import { setCapacitySchema, updateUnitSchema } from "./schema";
import type { UnitRecord } from "./types";
import { REQUIRED_REQUIREMENTS } from "@/modules/catalog/constants";
import type { ReadinessSnapshot } from "@/modules/catalog/readiness";

const NOW = new Date("2030-06-01T12:00:00Z");
const OPEN = { from: null, to: null };

const unit = (key: string, over: Partial<UnitRecord> = {}): UnitRecord => ({
  id: `id-${key}`,
  placementId: "p",
  unitKey: key,
  sellable: !key.startsWith("HOST-"),
  activeFrom: null,
  activeTo: null,
  operationalState: "ACTIVE",
  version: 1,
  ...over,
});

describe("unit keys", () => {
  it("generates WALL-1, PAID-01..NN and HOST-01..MM", () => {
    expect(unitKey("WALL", 1)).toBe("WALL-1");
    expect(unitKey("PAID", 1)).toBe("PAID-01");
    expect(unitKey("PAID", 12)).toBe("PAID-12");
    expect(unitKey("HOST", 2)).toBe("HOST-02");
    expect(() => unitKey("PAID", 0)).toThrow();
    expect(() => unitKey("PAID", 100)).toThrow();
  });
  it("parses keys back", () => {
    expect(parseUnitKey("PAID-08")).toEqual({ kind: "PAID", n: 8 });
    expect(parseUnitKey("WALL-1")).toEqual({ kind: "WALL", n: 1 });
    expect(parseUnitKey("EXTRA-1")).toBeNull();
  });
});

describe("Accra dates", () => {
  it("validates real calendar dates only", () => {
    expect(isValidDateString("2030-02-28")).toBe(true);
    expect(isValidDateString("2030-02-30")).toBe(false);
    expect(isValidDateString("30-02-2030")).toBe(false);
  });
  it("stores the inclusive last day as an exclusive end and shows it back inclusive", () => {
    expect(lastDayToExclusive("2030-06-30")).toBe("2030-07-01");
    expect(lastDayToExclusive("2030-12-31")).toBe("2031-01-01");
    expect(lastDayToExclusive("2032-02-28")).toBe("2032-02-29");
    expect(exclusiveToLastDay("2031-01-01")).toBe("2030-12-31");
    expect(exclusiveToLastDay(lastDayToExclusive("2030-03-15"))).toBe("2030-03-15");
  });
  it("uses the UTC date as the Accra date (UTC+0, no daylight saving)", () => {
    expect(accraToday(new Date("2030-06-01T23:59:59Z"))).toBe("2030-06-01");
    expect(accraToday(new Date("2030-06-02T00:00:00Z"))).toBe("2030-06-02");
  });
  it("treats windows as half open", () => {
    const w = { from: "2030-06-01", to: "2030-07-01" };
    expect(windowCovers(w, "2030-06-01", "2030-07-01")).toBe(true);
    expect(windowCovers(w, "2030-06-30", "2030-07-02")).toBe(false);
    expect(windowCovers(OPEN, "1999-01-01", "2999-01-01")).toBe(true);
    expect(windowWidens(w, { from: "2030-06-01", to: "2030-07-02" })).toBe(true);
    expect(windowWidens(w, { from: "2030-06-02", to: "2030-07-01" })).toBe(false);
    expect(windowWidens(w, OPEN)).toBe(true);
    expect(windowWidens(OPEN, w)).toBe(false);
  });
});

describe("input schema", () => {
  const base = { expectedVersion: 1, activeFrom: null, activeLastDay: null };
  it("bounds the counts", () => {
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 8, hostCount: 2 }).success).toBe(true);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 0, hostCount: 0 }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 33, hostCount: 0 }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1, hostCount: 9 }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1.5, hostCount: 0 }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1, hostCount: -1 }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1, hostCount: 0, extra: true }).success).toBe(false);
  });
  it("rejects bad or reversed dates", () => {
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1, hostCount: 0, activeFrom: "2030-13-01" }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1, hostCount: 0, activeFrom: "2030-06-10", activeLastDay: "2030-06-09" }).success).toBe(false);
    expect(setCapacitySchema.safeParse({ ...base, paidCount: 1, hostCount: 0, activeFrom: "2030-06-10", activeLastDay: "2030-06-10" }).success).toBe(true);
  });
  it("requires a change for unit updates", () => {
    expect(updateUnitSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(updateUnitSchema.safeParse({ expectedVersion: 1, operationalState: "PAUSED" }).success).toBe(true);
    expect(updateUnitSchema.safeParse({ expectedVersion: 1, operationalState: "GONE" }).success).toBe(false);
  });
});

describe("planCapacity", () => {
  it("plans a wall as exactly WALL-1", () => {
    const plan = planCapacity({ format: "WALL", existing: [], paid: 0, host: 0, window: OPEN });
    expect(plan.create).toEqual([{ unitKey: "WALL-1", sellable: true }]);
    expect(plan.increases).toBe(true);
  });
  it("plans N sellable paid units and M non-sellable host units", () => {
    const plan = planCapacity({ format: "SCREEN", existing: [], paid: 3, host: 2, window: OPEN });
    expect(plan.create).toEqual([
      { unitKey: "PAID-01", sellable: true },
      { unitKey: "PAID-02", sellable: true },
      { unitKey: "PAID-03", sellable: true },
      { unitKey: "HOST-01", sellable: false },
      { unitKey: "HOST-02", sellable: false },
    ]);
  });
  it("is a no-op when the set already matches", () => {
    const existing = [unit("PAID-01"), unit("PAID-02"), unit("HOST-01")];
    const plan = planCapacity({ format: "SCREEN", existing, paid: 2, host: 1, window: OPEN });
    expect(plan.create).toEqual([]);
    expect(plan.changes).toEqual([]);
    expect(plan.increases).toBe(false);
  });
  it("retires units beyond the count and never renumbers", () => {
    const existing = [unit("PAID-01"), unit("PAID-02"), unit("PAID-03")];
    const plan = planCapacity({ format: "SCREEN", existing, paid: 1, host: 0, window: OPEN });
    expect(plan.retire).toEqual(["PAID-02", "PAID-03"]);
    expect(plan.create).toEqual([]);
    expect(plan.increases).toBe(false);
    expect(plan.changes.every((c) => c.patch.operationalState === "RETIRED" && c.patch.sellable === false)).toBe(true);
  });
  it("reactivates retired keys before creating new ones", () => {
    const existing = [unit("PAID-01"), unit("PAID-02", { operationalState: "RETIRED", sellable: false })];
    const plan = planCapacity({ format: "SCREEN", existing, paid: 3, host: 0, window: OPEN });
    expect(plan.reactivate).toEqual(["PAID-02"]);
    expect(plan.create).toEqual([{ unitKey: "PAID-03", sellable: true }]);
    expect(plan.increases).toBe(true);
  });
  it("keeps host units non-sellable when reactivated", () => {
    const existing = [unit("HOST-01", { operationalState: "RETIRED", sellable: false })];
    const plan = planCapacity({ format: "SCREEN", existing: [unit("PAID-01"), ...existing], paid: 1, host: 1, window: OPEN });
    expect(plan.changes[0]!.patch).toEqual({ operationalState: "ACTIVE", sellable: false });
  });
  it("leaves staff chosen PAUSED units alone", () => {
    const existing = [unit("PAID-01", { operationalState: "PAUSED" })];
    expect(planCapacity({ format: "SCREEN", existing, paid: 1, host: 0, window: OPEN }).changes).toEqual([]);
  });
  it("applies a changed window and flags shrinking separately from widening", () => {
    const existing = [unit("WALL-1", { activeFrom: "2030-06-01", activeTo: "2030-09-01" })];
    const shrink = planCapacity({ format: "WALL", existing, paid: 0, host: 0, window: { from: "2030-06-01", to: "2030-08-01" } });
    expect(shrink.windowUpdated).toEqual(["WALL-1"]);
    expect(shrink.increases).toBe(false);
    const widen = planCapacity({ format: "WALL", existing, paid: 0, host: 0, window: OPEN });
    expect(widen.increases).toBe(true);
  });
});

describe("reservation conflicts", () => {
  const r = { unitId: "u", startDate: "2030-07-01", endDate: "2030-07-08" };
  it("refuses anything that makes the unit not usable", () => {
    expect(reservationConflicts({ sellable: false, operationalState: "ACTIVE", activeFrom: null, activeTo: null }, [r])).toHaveLength(1);
    expect(reservationConflicts({ sellable: true, operationalState: "PAUSED", activeFrom: null, activeTo: null }, [r])).toHaveLength(1);
    expect(reservationConflicts({ sellable: true, operationalState: "RETIRED", activeFrom: null, activeTo: null }, [r])).toHaveLength(1);
  });
  it("refuses a window that no longer covers the reservation, allows one that does", () => {
    const usable = { sellable: true, operationalState: "ACTIVE" as const };
    expect(reservationConflicts({ ...usable, activeFrom: null, activeTo: "2030-07-08" }, [r])).toHaveLength(0);
    expect(reservationConflicts({ ...usable, activeFrom: null, activeTo: "2030-07-07" }, [r])).toHaveLength(1);
    expect(reservationConflicts({ ...usable, activeFrom: "2030-07-02", activeTo: null }, [r])).toHaveLength(1);
  });
  it("reports increases in availability", () => {
    const base = unit("PAID-01", { operationalState: "PAUSED" });
    expect(increasesAvailability(base, { ...base, operationalState: "ACTIVE" })).toBe(true);
    expect(increasesAvailability(unit("PAID-01"), { ...unit("PAID-01"), operationalState: "PAUSED" })).toBe(false);
  });
});

describe("commitment gate (pure)", () => {
  const record = (type: (typeof REQUIRED_REQUIREMENTS)[number], over: Partial<ReadinessSnapshot> = {}): ReadinessSnapshot => ({
    placementId: null,
    requirementType: type,
    status: "VERIFIED",
    validUntil: new Date("2030-12-31T23:59:59.999Z"),
    noExpiry: false,
    notRequiredReason: null,
    ...over,
  });
  const all = (over: Partial<ReadinessSnapshot> = {}) => REQUIRED_REQUIREMENTS.map((t) => record(t, over));
  const input = (over: Partial<CommitmentGateInput> = {}, records = all()): CommitmentGateInput => ({
    site: { publicTitle: "S", area: "A", city: "C", state: "READY", publishedAt: new Date("2030-01-01") },
    placement: {
      format: "WALL",
      publicSlug: "w",
      publicTitle: "W",
      photoAssetRef: "placements/w.jpg",
      widthMm: 1000,
      heightMm: 1000,
      resolutionWidthPx: null,
      resolutionHeightPx: null,
      orientation: null,
      operatingHoursSpec: null,
      capacity: 1,
      state: "READY",
      publishedAt: new Date("2030-01-01"),
      readinessVerifiedAt: new Date("2030-01-01"),
      readinessValidUntil: new Date("2030-12-31T23:59:59.999Z"),
    },
    placementId: "p",
    records,
    now: NOW,
    ...over,
  });
  it("passes when published and every approval is verified and unexpired", () => {
    expect(isEligible(input())).toBe(true);
  });
  it("accepts NOT_REQUIRED with a reason and a no-expiry choice", () => {
    const records = [...all().slice(1), record("RIGHTS", { status: "NOT_REQUIRED", validUntil: null, notRequiredReason: "Owner supplied" })];
    expect(isEligible(input({}, records))).toBe(true);
    expect(isEligible(input({}, [...all().slice(1), record("RIGHTS", { validUntil: null, noExpiry: true })]))).toBe(true);
  });
  it("fails closed on unknown validity, expiry, revoked and missing records", () => {
    expect(isEligible(input({}, [...all().slice(1), record("RIGHTS", { validUntil: null, noExpiry: false })]))).toBe(false);
    expect(isEligible(input({}, all({ validUntil: new Date("2030-06-01T12:00:00Z") })))).toBe(false);
    expect(isEligible(input({}, all({ validUntil: new Date("2030-05-31T23:59:59.999Z") })))).toBe(false);
    expect(isEligible(input({}, [...all().slice(1), record("RIGHTS", { status: "REVOKED" })]))).toBe(false);
    expect(isEligible(input({}, all().slice(1)))).toBe(false);
    expect(isEligible(input({}, [...all().slice(1), record("RIGHTS", { status: "PENDING", validUntil: null })]))).toBe(false);
  });
  it("lists which items are missing", () => {
    const codes = evaluateCommitmentGate(input({}, all().slice(2))).map((m) => m.code);
    expect(codes).toContain("readiness.RIGHTS");
    expect(codes).toContain("readiness.OWNER_AUTHORITY");
  });
  it("fails closed on unpublished, paused or archived states and an expired cached summary", () => {
    const base = input();
    for (const state of ["DRAFT", "PAUSED", "ARCHIVED"] as const) {
      expect(isEligible({ ...base, placement: { ...base.placement, state } })).toBe(false);
      expect(isEligible({ ...base, site: { ...base.site, state } })).toBe(false);
    }
    expect(isEligible({ ...base, placement: { ...base.placement, readinessValidUntil: new Date("2030-06-01T12:00:00Z") } })).toBe(false);
    expect(isEligible({ ...base, site: { ...base.site, publishedAt: null } })).toBe(false);
  });
});
