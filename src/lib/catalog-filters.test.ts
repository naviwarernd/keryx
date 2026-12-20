import { describe, expect, it } from "vitest";
import { encodeCatalogCursor } from "./catalog";
import { catalogHref, parseCatalogFilters } from "./catalog-filters";

describe("parseCatalogFilters", () => {
  it("accepts known formats case-insensitively", () => {
    expect(parseCatalogFilters({ format: "wall" }).format).toBe("WALL");
    expect(parseCatalogFilters({ format: "SCREEN" }).format).toBe("SCREEN");
  });
  it("rejects unknown formats and records them", () => {
    const f = parseCatalogFilters({ format: "billboard" });
    expect(f.format).toBeUndefined();
    expect(f.rejected).toEqual(["format"]);
  });
  it("trims areas and rejects oversized or control-character areas", () => {
    expect(parseCatalogFilters({ area: "  Osu " }).area).toBe("Osu");
    expect(parseCatalogFilters({ area: "x".repeat(81) }).rejected).toEqual(["area"]);
    expect(parseCatalogFilters({ area: "a\u0000b" }).rejected).toEqual(["area"]);
  });
  it("takes the first value of repeated parameters", () => {
    expect(parseCatalogFilters({ format: ["screen", "wall"] }).format).toBe("SCREEN");
  });
  it("validates cursors", () => {
    expect(parseCatalogFilters({ cursor: encodeCatalogCursor("abc-def") }).cursor).toBeTruthy();
    expect(parseCatalogFilters({ cursor: "!!!" }).rejected).toEqual(["cursor"]);
  });
  it("builds hrefs", () => {
    expect(catalogHref({})).toBe("/locations");
    expect(catalogHref({ format: "WALL", area: "East Legon" }, "abc")).toBe("/locations?format=wall&area=East+Legon&cursor=abc");
  });
});
