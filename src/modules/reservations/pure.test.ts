import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  compareUnitKeys,
  generateBookingReference,
  holdExpiry,
  IDEMPOTENCY_KEY_PATTERN,
  isExclusionViolation,
  isHoldLive,
  isRetryableTransactionError,
  payloadHash,
  pgCode,
  pickUnits,
  sortedPlacementIds,
  sortLinesForLocking,
  unitCoversRange,
} from "./pure";

describe("hold expiry arithmetic", () => {
  const now = new Date("2030-06-01T12:00:00.000Z");
  it("adds the configured hours in UTC", () => {
    expect(holdExpiry(now, 48).toISOString()).toBe("2030-06-03T12:00:00.000Z");
    expect(holdExpiry(now, 1).toISOString()).toBe("2030-06-01T13:00:00.000Z");
    expect(holdExpiry(now, 720).toISOString()).toBe("2030-07-01T12:00:00.000Z");
  });
  it("is not shifted by a daylight saving change", () => {
    expect(holdExpiry(new Date("2030-03-30T23:00:00Z"), 24).toISOString()).toBe("2030-03-31T23:00:00.000Z");
  });
  it("rejects hours outside 1..720 or fractional", () => {
    for (const h of [0, -1, 721, 1.5, Number.NaN]) expect(() => holdExpiry(now, h)).toThrow(RangeError);
  });
  it("a hold is live strictly before its expiry instant", () => {
    const exp = holdExpiry(now, 2);
    expect(isHoldLive(exp, new Date(exp.getTime() - 1))).toBe(true);
    expect(isHoldLive(exp, exp)).toBe(false);
    expect(isHoldLive(exp, new Date(exp.getTime() + 1))).toBe(false);
  });
});

describe("deterministic lock ordering", () => {
  const line = (id: string, placementId: string, startDate: string, endDate = "2031-02-01") => ({ id, placementId, startDate, endDate });
  it("orders by placement, start, end, id regardless of input order", () => {
    const lines = [line("c", "p2", "2031-01-01"), line("a", "p1", "2031-01-09"), line("b", "p1", "2031-01-01"), line("d", "p1", "2031-01-01", "2031-01-05")];
    const expected = ["d", "b", "a", "c"];
    expect(sortLinesForLocking(lines).map((l) => l.id)).toEqual(expected);
    expect(sortLinesForLocking([...lines].reverse()).map((l) => l.id)).toEqual(expected);
  });
  it("does not mutate its input and de-duplicates placement ids in sorted order", () => {
    const lines = [line("x", "p2", "2031-01-01"), line("y", "p1", "2031-01-01")];
    sortLinesForLocking(lines);
    expect(lines[0]!.id).toBe("x");
    expect(sortedPlacementIds(["p2", "p1", "p2"])).toEqual(["p1", "p2"]);
  });
  it("sorts unit keys numerically within a prefix", () => {
    expect(["PAID-10", "PAID-02", "PAID-01", "HOST-01"].sort(compareUnitKeys)).toEqual(["HOST-01", "PAID-01", "PAID-02", "PAID-10"]);
  });
});

describe("unit picking", () => {
  const unit = (n: number, extra: Partial<{ activeFrom: string | null; activeTo: string | null }> = {}) => ({ id: `u${n}`, unitKey: `PAID-0${n}`, activeFrom: null, activeTo: null, ...extra });
  const all = [unit(3), unit(1), unit(2)];
  it("takes the lowest keys first", () => {
    expect(pickUnits(all, new Set(), "2031-01-01", "2031-01-08", 2)).toEqual(["u1", "u2"]);
  });
  it("skips busy units and returns null on a shortfall", () => {
    expect(pickUnits(all, new Set(["u1"]), "2031-01-01", "2031-01-08", 2)).toEqual(["u2", "u3"]);
    expect(pickUnits(all, new Set(["u1", "u2"]), "2031-01-01", "2031-01-08", 2)).toBeNull();
  });
  it("respects the unit active window (end exclusive)", () => {
    const windowed = [unit(1, { activeFrom: "2031-01-05", activeTo: "2031-01-20" })];
    expect(unitCoversRange(windowed[0]!, "2031-01-05", "2031-01-20")).toBe(true);
    expect(pickUnits(windowed, new Set(), "2031-01-04", "2031-01-10", 1)).toBeNull();
    expect(pickUnits(windowed, new Set(), "2031-01-10", "2031-01-21", 1)).toBeNull();
    expect(pickUnits(windowed, new Set(), "2031-01-10", "2031-01-20", 1)).toEqual(["u1"]);
  });
});

describe("idempotency payload hashing", () => {
  it("is independent of key order and depth", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
    expect(payloadHash("hold", "q1", { expectedVersion: 2, x: 1 })).toBe(payloadHash("hold", "q1", { x: 1, expectedVersion: 2 }));
  });
  it("changes with the action, the target or any value", () => {
    const base = payloadHash("hold", "q1", { expectedVersion: 2 });
    expect(payloadHash("confirm", "q1", { expectedVersion: 2 })).not.toBe(base);
    expect(payloadHash("hold", "q2", { expectedVersion: 2 })).not.toBe(base);
    expect(payloadHash("hold", "q1", { expectedVersion: 3 })).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });
  it("ignores undefined fields", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
  it("validates the Idempotency-Key format", () => {
    for (const ok of ["abcdefgh", "a1_b2-c3:d4.e5", "x".repeat(128)]) expect(IDEMPOTENCY_KEY_PATTERN.test(ok)).toBe(true);
    for (const bad of ["short", "has space 1234", "x".repeat(129), "semi;colon12"]) expect(IDEMPOTENCY_KEY_PATTERN.test(bad)).toBe(false);
  });
});

describe("database error classification", () => {
  it("reads the code from the error or its cause", () => {
    expect(pgCode({ code: "23P01" })).toBe("23P01");
    expect(pgCode({ cause: { code: "40001" } })).toBe("40001");
    expect(pgCode(new Error("x"))).toBeUndefined();
    expect(isExclusionViolation({ cause: { code: "23P01" } })).toBe(true);
    expect(isRetryableTransactionError({ code: "40P01" })).toBe(true);
    expect(isRetryableTransactionError({ code: "23P01" })).toBe(false);
  });
  it("generates booking references without look-alike glyphs", () => {
    for (let i = 0; i < 50; i++) expect(generateBookingReference()).toMatch(/^BK-[A-HJ-NP-Z2-9]{8}$/);
  });
});
