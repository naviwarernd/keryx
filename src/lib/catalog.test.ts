import { describe, expect, it, vi } from "vitest";
import { getPublicPlacements, type PublicPlacement } from "./catalog";

const sample: PublicPlacement = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "example",
  title: "Example",
  format: "WALL",
  summary: null,
  area: "Area",
  city: "City",
};

describe("getPublicPlacements", () => {
  it("returns [] without loading when the flag is off", async () => {
    const load = vi.fn(async () => [sample]);
    expect(await getPublicPlacements({ inventoryEnabled: false, load })).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });

  it("returns [] when the environment flag is unset or not the literal true", async () => {
    const load = vi.fn(async () => [sample]);
    for (const value of [undefined, "", "TRUE", "1"]) {
      vi.stubEnv("ENABLE_PUBLIC_INVENTORY", value as string);
      expect(await getPublicPlacements({ load })).toEqual([]);
    }
    vi.unstubAllEnvs();
    expect(load).not.toHaveBeenCalled();
  });

  it("returns loaded eligible placements when the flag is true", async () => {
    const now = new Date("2030-01-01T00:00:00Z");
    const load = vi.fn(async () => [sample]);
    expect(await getPublicPlacements({ inventoryEnabled: true, now, load })).toEqual([sample]);
    expect(load).toHaveBeenCalledWith(now);
  });

  it("honours the environment flag when true", async () => {
    vi.stubEnv("ENABLE_PUBLIC_INVENTORY", "true");
    const load = vi.fn(async () => []);
    await getPublicPlacements({ load });
    vi.unstubAllEnvs();
    expect(load).toHaveBeenCalledOnce();
  });
});

describe("getPublicPlacements failure handling", () => {
  it("returns [] and logs only the error name when loading fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const load = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED secret-host");
    });
    expect(await getPublicPlacements({ inventoryEnabled: true, load })).toEqual([]);
    expect(spy).toHaveBeenCalledWith("Public catalog load failed", "Error");
    spy.mockRestore();
  });
});
