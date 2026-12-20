import { execFileSync } from "node:child_process";
import { test } from "@playwright/test";
import { dbInfo } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e tests/e2e/leads/screenshots-admin.spec.ts
// Synthetic users only, created in the disposable e2e database.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const [name, kind] of [["admin", "staff"], ["admin-denied", "non-staff"]] as const) {
  for (const width of [360, 1440]) {
    test(`screenshot ${name} at ${width}`, async ({ page, context }) => {
      const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", kind], {
        env: { ...process.env, APP_ENV: "test" },
        encoding: "utf8",
      });
      const seeded = JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
      await context.addCookies([{ name: seeded.name, value: seeded.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/admin");
      await page.screenshot({ path: `docs/screenshots/${name}-${width}.png`, fullPage: true });
    });
  }
}
