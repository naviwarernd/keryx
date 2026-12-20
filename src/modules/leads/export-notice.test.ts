import { describe, expect, it } from "vitest";
import { exportTruncationNotice } from "./export-notice";

describe("exportTruncationNotice", () => {
  it("is silent at or under the cap", () => {
    expect(exportTruncationNotice(0)).toBeNull();
    expect(exportTruncationNotice(1000)).toBeNull();
  });
  it("names the match count and the cap when truncated", () => {
    const text = exportTruncationNotice(1001);
    expect(text).toContain("1001 leads match");
    expect(text).toContain("newest 1000");
  });
  it("honours a custom cap", () => {
    expect(exportTruncationNotice(6, 5)).toContain("newest 5");
  });
});
