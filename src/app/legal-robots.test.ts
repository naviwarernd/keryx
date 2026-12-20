import { describe, expect, it } from "vitest";
import { metadata as privacy } from "./privacy/page";
import { metadata as terms } from "./terms/page";
import { robotsFor } from "@/lib/seo";

// The layout allows indexing under APP_ENV=production, so the page-level setting is the only guard.
describe("draft legal pages", () => {
  it("set their own noindex, independent of the layout, so production still excludes them", () => {
    expect(robotsFor("production")).toMatchObject({ index: true });
    for (const meta of [privacy, terms]) {
      expect(meta.robots).toMatchObject({ index: false, follow: false });
    }
  });
});
