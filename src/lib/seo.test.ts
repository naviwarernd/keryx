import { describe, expect, it } from "vitest";
import { DRAFT_ROBOTS, robotsFor } from "./seo";

describe("robotsFor", () => {
  it("allows indexing only in production", () => {
    expect(robotsFor("production")).toEqual({ index: true, follow: true });
  });

  it.each(["development", "preview", "test", "", "Production"])("blocks indexing for %j", (value) => {
    expect(robotsFor(value)).toEqual({ index: false, follow: false });
  });

  it("keeps draft pages noindex", () => {
    expect(DRAFT_ROBOTS).toEqual({ index: false, follow: false });
  });
});
