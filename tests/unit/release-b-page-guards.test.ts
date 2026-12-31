import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { enumerateReleaseB } from "../helpers/route-enumerator";

/**
 * Pages cannot be rendered in a unit test, so the ordering rule is checked on source: in every Release B page the portal flag
 * guard (404 before anything is read) must come before the first await, session read or database access in the default export.
 * Server actions are exercised behaviourally in tests/integration/authz-actions-matrix.test.ts and routes in authz-matrix.test.ts;
 * the e2e flag-off matrix (tests/e2e/flag-off-matrix.spec.ts) requests every page against a flag-off build.
 */
describe("Release B pages check the flag first", () => {
  for (const page of enumerateReleaseB().filter((e) => e.kind === "page")) {
    it(`${page.route}`, () => {
      const source = readFileSync(join(process.cwd(), "src", "app", page.file), "utf8");
      const start = source.search(/export default (async )?function/);
      expect(start, "default export").toBeGreaterThan(-1);
      const body = source.slice(start);
      const guard = body.search(/requirePortalFlag\(\)|isPilotPortalEnabled\(\)\s*\)\s*notFound\(\)|!isPilotPortalEnabled\(\)/);
      expect(guard, "flag guard in the default export").toBeGreaterThan(-1);
      const firstRead = body.search(/await |requirePageStaff|requireMember|getDb\(|getCurrentMembership/);
      expect(firstRead === -1 || guard < firstRead, "flag guard before the first await or read").toBe(true);
    });
  }

  it("the layout of /portal checks the flag too (nothing renders around a disabled page)", () => {
    const source = readFileSync(join(process.cwd(), "src", "app", "(portal)", "portal", "layout.tsx"), "utf8");
    expect(source).toMatch(/isPilotPortalEnabled|notFound/);
  });
});
