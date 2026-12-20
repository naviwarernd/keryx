import { describe, expect, it } from "vitest";
import { LEAD_STATES } from "./constants";
import { allowedTargets, checkTransition } from "./transitions";

describe("lead transitions", () => {
  it("allows the forward path", () => {
    expect(checkTransition("NEW", "CONTACTED", null).ok).toBe(true);
    expect(checkTransition("CONTACTED", "QUALIFIED", undefined).ok).toBe(true);
    expect(checkTransition("QUALIFIED", "WON", null).ok).toBe(true);
  });
  it("requires a reason for LOST, INVALID, DUPLICATE and reopen", () => {
    expect(checkTransition("QUALIFIED", "LOST", null)).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
    expect(checkTransition("QUALIFIED", "LOST", "   ")).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
    expect(checkTransition("QUALIFIED", "LOST", "No budget").ok).toBe(true);
    expect(checkTransition("NEW", "INVALID", null)).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
    expect(checkTransition("CONTACTED", "DUPLICATE", "Same as KX-1").ok).toBe(true);
    for (const from of ["LOST", "INVALID", "DUPLICATE"] as const) {
      expect(checkTransition(from, "NEW", null)).toMatchObject({ ok: false, code: "REASON_REQUIRED" });
      expect(checkTransition(from, "NEW", "Contacted us again").ok).toBe(true);
    }
  });
  it("rejects skips, backwards moves, no-ops and WON reopen", () => {
    expect(checkTransition("NEW", "QUALIFIED", null)).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("NEW", "WON", null)).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("CONTACTED", "NEW", "x")).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("NEW", "NEW", "x")).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("WON", "NEW", "x")).toMatchObject({ code: "INVALID_TRANSITION" });
    expect(checkTransition("LOST", "WON", "x")).toMatchObject({ code: "INVALID_TRANSITION" });
  });
  it("lists targets for every state", () => {
    for (const s of LEAD_STATES) expect(Array.isArray(allowedTargets(s))).toBe(true);
    expect(allowedTargets("LOST")).toEqual(["NEW"]);
    expect(allowedTargets("WON")).toEqual([]);
  });
});
