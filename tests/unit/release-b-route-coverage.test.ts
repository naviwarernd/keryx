import { describe, expect, it } from "vitest";
import { enumerateKeys, enumerateReleaseB, RELEASE_A_ALLOWLIST } from "../helpers/route-enumerator";
import { RELEASE_B_REGISTRY } from "../helpers/release-b-registry";

describe("Release B route coverage", () => {
  const found = enumerateKeys();
  const registered = Object.keys(RELEASE_B_REGISTRY).sort();

  it("finds the Release B surface (guards against an enumerator that silently finds nothing)", () => {
    expect(found.filter((k) => k.startsWith("GET api/") || k.startsWith("POST api/")).length).toBeGreaterThan(70);
    expect(found.filter((k) => k.startsWith("ACTION ")).length).toBeGreaterThan(40);
    expect(found.filter((k) => k.startsWith("PAGE ")).length).toBeGreaterThan(15);
  });

  it("has a registry entry (flag-off and authorization matrix) for every Release B route, page and server action", () => {
    const missing = found.filter((k) => !registered.includes(k));
    expect(missing, `Release B routes without an entry in tests/helpers/release-b-registry.ts: ${missing.join(", ")}`).toEqual([]);
  });

  it("has no stale registry entry for a route that no longer exists", () => {
    const stale = registered.filter((k) => !found.includes(k));
    expect(stale, `registry entries without a route: ${stale.join(", ")}`).toEqual([]);
  });

  it("keeps the Release A allowlist honest: every allowlisted path exists", async () => {
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    for (const entry of RELEASE_A_ALLOWLIST) expect(existsSync(join(process.cwd(), "src", "app", entry)), entry).toBe(true);
  });

  it("assigns every api entry a family consistent with its path", () => {
    for (const entry of enumerateReleaseB().filter((e) => e.kind === "api")) {
      for (const method of entry.members) {
        const spec = RELEASE_B_REGISTRY[`${method} ${entry.route}`]!;
        if (entry.route.startsWith("api/cron")) expect(spec.family).toBe("cron");
        else if (entry.route.startsWith("api/v1/portal")) expect(["portal", "portal-session", "portal-upload"]).toContain(spec.family);
        else expect(["admin", "admin-upload"]).toContain(spec.family);
      }
    }
  });
});
