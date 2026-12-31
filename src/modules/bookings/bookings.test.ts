import { describe, expect, it } from "vitest";
import { canTransition, computeBlockers, hasEnded, isBlocked, nextForwardTarget, TRANSITIONS, withinContract, type BlockerInput, type BookingStatus } from "./pure";
import { splitCommittedRange } from "@/modules/reservations/pure";
import { cancelSchema, transitionSchema } from "./schema";

const ALL: BookingStatus[] = ["CONFIRMED", "SCHEDULED", "LIVE", "COMPLETED", "CANCELLED"];

describe("booking transition table", () => {
  it("allows exactly the documented moves", () => {
    const allowed = ALL.flatMap((a) => ALL.filter((b) => canTransition(a, b)).map((b) => `${a}>${b}`));
    expect(allowed).toEqual(["CONFIRMED>SCHEDULED", "CONFIRMED>CANCELLED", "SCHEDULED>LIVE", "SCHEDULED>CANCELLED", "LIVE>COMPLETED", "LIVE>CANCELLED"]);
  });
  it("final states have no way out and nothing skips a state", () => {
    expect(TRANSITIONS.COMPLETED).toEqual([]);
    expect(TRANSITIONS.CANCELLED).toEqual([]);
    expect(canTransition("CONFIRMED", "LIVE")).toBe(false);
    expect(canTransition("CONFIRMED", "COMPLETED")).toBe(false);
    expect(canTransition("SCHEDULED", "COMPLETED")).toBe(false);
    expect(canTransition("LIVE", "SCHEDULED")).toBe(false);
    expect(canTransition("COMPLETED", "CANCELLED")).toBe(false);
  });
  it("names the next forward step", () => {
    expect(nextForwardTarget("CONFIRMED")).toBe("SCHEDULED");
    expect(nextForwardTarget("SCHEDULED")).toBe("LIVE");
    expect(nextForwardTarget("LIVE")).toBe("COMPLETED");
    expect(nextForwardTarget("CANCELLED")).toBeNull();
  });
});

const clear: BlockerInput = {
  target: "SCHEDULED",
  today: "2031-01-03",
  startDate: "2031-01-01",
  endDate: "2031-01-08",
  invoice: "ISSUED",
  paymentStatus: "PAID",
  creativeApproved: true,
  reportEvidenceApproved: true,
  ineligiblePlacements: 0,
  openIncidents: 0,
  scheduleRecorded: true,
};
const codes = (i: Partial<BlockerInput>) => computeBlockers({ ...clear, ...i }).map((b) => b.code);

describe("blocker computation", () => {
  it("has no blockers when every condition holds", () => {
    expect(codes({})).toEqual([]);
    expect(codes({ target: "LIVE" })).toEqual([]);
  });
  it("only a fully PAID issued invoice counts as paid", () => {
    for (const status of ["UNPAID", "PARTIAL", "REFUNDED", null] as const) expect(codes({ paymentStatus: status })).toEqual(["PAYMENT_NOT_PAID"]);
    expect(codes({ paymentStatus: "PAID" })).toEqual([]);
  });
  it("a missing or VOID invoice is not paid", () => {
    expect(codes({ invoice: null, paymentStatus: null })).toEqual(["INVOICE_MISSING"]);
    expect(codes({ invoice: "VOID", paymentStatus: "PAID" })).toEqual(["INVOICE_VOID"]);
  });
  it("lists every blocker at once", () => {
    expect(codes({ paymentStatus: "PARTIAL", creativeApproved: false, ineligiblePlacements: 1, openIncidents: 2, scheduleRecorded: false })).toEqual([
      "PAYMENT_NOT_PAID",
      "CREATIVE_NOT_APPROVED",
      "PLACEMENT_NOT_ELIGIBLE",
      "OPEN_INCIDENT",
      "SCHEDULE_NOT_RECORDED",
    ]);
  });
  it("LIVE needs the contracted dates, payment, creative, eligibility and no incident, but not the schedule record", () => {
    expect(codes({ target: "LIVE", scheduleRecorded: false })).toEqual([]);
    expect(codes({ target: "LIVE", today: "2030-12-31" })).toEqual(["START_DATE_NOT_REACHED"]);
    expect(codes({ target: "LIVE", today: "2031-01-08" })).toEqual(["END_DATE_PASSED"]);
    expect(codes({ target: "LIVE", paymentStatus: "PARTIAL" })).toEqual(["PAYMENT_NOT_PAID"]);
  });
  it("COMPLETED needs the end date passed (exclusive) and the report gate", () => {
    expect(codes({ target: "COMPLETED", today: "2031-01-07" })).toEqual(["END_DATE_NOT_PASSED"]);
    expect(codes({ target: "COMPLETED", today: "2031-01-08" })).toEqual([]);
    expect(codes({ target: "COMPLETED", today: "2031-01-08", reportEvidenceApproved: false })).toEqual(["REPORT_EVIDENCE_NOT_APPROVED"]);
    expect(codes({ target: "COMPLETED", today: "2031-01-02", reportEvidenceApproved: false })).toEqual(["END_DATE_NOT_PASSED", "REPORT_EVIDENCE_NOT_APPROVED"]);
  });
  it("COMPLETED does not look at payment or creative", () => {
    expect(codes({ target: "COMPLETED", today: "2031-01-09", paymentStatus: "UNPAID", creativeApproved: false })).toEqual([]);
  });
  it("end is exclusive and contract membership is half open", () => {
    expect(hasEnded("2031-01-08", "2031-01-07")).toBe(false);
    expect(hasEnded("2031-01-08", "2031-01-08")).toBe(true);
    expect(withinContract("2031-01-01", "2031-01-01", "2031-01-08")).toBe(true);
    expect(withinContract("2031-01-07", "2031-01-01", "2031-01-08")).toBe(true);
    expect(withinContract("2031-01-08", "2031-01-01", "2031-01-08")).toBe(false);
  });
  it("blocked is derived: LIVE with an open incident only", () => {
    expect(isBlocked("LIVE", 1)).toBe(true);
    expect(isBlocked("LIVE", 0)).toBe(false);
    for (const s of ["CONFIRMED", "SCHEDULED", "COMPLETED", "CANCELLED"] as const) expect(isBlocked(s, 3)).toBe(false);
  });
});

describe("cancellation date splitting", () => {
  const r = { startDate: "2031-01-01", endDate: "2031-01-08" };
  it("releases everything when the release date is on or before the start", () => {
    expect(splitCommittedRange(r, "2031-01-01")).toEqual({ kept: null, released: r });
    expect(splitCommittedRange(r, "2030-12-01")).toEqual({ kept: null, released: r });
  });
  it("keeps everything when the release date is on or after the end", () => {
    expect(splitCommittedRange(r, "2031-01-08")).toEqual({ kept: r, released: null });
    expect(splitCommittedRange(r, "2031-02-01")).toEqual({ kept: r, released: null });
  });
  it("splits a straddling range into adjacent parts that cover it exactly", () => {
    const s = splitCommittedRange(r, "2031-01-04");
    expect(s.kept).toEqual({ startDate: "2031-01-01", endDate: "2031-01-04" });
    expect(s.released).toEqual({ startDate: "2031-01-04", endDate: "2031-01-08" });
  });
  it("splits a one day remainder and a one day kept part", () => {
    expect(splitCommittedRange(r, "2031-01-02").kept).toEqual({ startDate: "2031-01-01", endDate: "2031-01-02" });
    expect(splitCommittedRange(r, "2031-01-07").released).toEqual({ startDate: "2031-01-07", endDate: "2031-01-08" });
  });
  it("rejects an empty range", () => {
    expect(() => splitCommittedRange({ startDate: "2031-01-01", endDate: "2031-01-01" }, "2031-01-01")).toThrow(RangeError);
  });
});

describe("transition input schema", () => {
  it("requires the activation evidence note for LIVE and a reason plus handling for CANCELLED", () => {
    expect(transitionSchema.safeParse({ target: "LIVE", expectedVersion: 1, activatedAt: "2031-01-02T08:00:00Z" }).success).toBe(false);
    expect(transitionSchema.safeParse({ target: "LIVE", expectedVersion: 1, activatedAt: "2031-01-02T08:00:00Z", evidenceNote: "SYNTHETIC" }).success).toBe(true);
    expect(transitionSchema.safeParse({ target: "CANCELLED", expectedVersion: 1, reason: "x" }).success).toBe(false);
    expect(transitionSchema.safeParse({ target: "CANCELLED", expectedVersion: 1, reason: "x", financialHandling: "NO_REFUND_DUE" }).success).toBe(true);
    expect(transitionSchema.safeParse({ target: "SCHEDULED", expectedVersion: 1, extra: 1 }).success).toBe(false);
    expect(transitionSchema.safeParse({ target: "CONFIRMED", expectedVersion: 1 }).success).toBe(false);
  });
  it("rejects a non positive or fractional refund amount", () => {
    const base = { expectedVersion: 1, reason: "x", financialHandling: "REFUND_REQUIRED" as const };
    for (const bad of [0, -1, 1.5, "abc", "0"]) expect(cancelSchema.safeParse({ ...base, amountPesewas: bad }).success).toBe(false);
    expect(cancelSchema.safeParse({ ...base, amountPesewas: "500" }).success).toBe(true);
  });
});
