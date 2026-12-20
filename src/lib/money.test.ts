import { describe, expect, it } from "vitest";
import { formatGhs } from "./money";

describe("formatGhs", () => {
  it("formats pesewas", () => {
    expect(formatGhs(125000)).toBe("GHS 1,250.00");
    expect(formatGhs(5)).toBe("GHS 0.05");
  });
});
