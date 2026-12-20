import { execFileSync } from "node:child_process";
import { test } from "@playwright/test";
import { dbInfo, insertLead } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e (the empty-state shots come from leads/empty/admin-empty.spec.ts).
// Synthetic users and leads only, created in the disposable e2e database.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

function seed(kind: "staff" | "non-staff") {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", kind], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
}

for (const width of [360, 1440]) {
  test(`screenshots admin at ${width}`, async ({ page, context }) => {
    const s = seed("staff");
    await context.addCookies([{ name: s.name, value: s.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
    await page.setViewportSize({ width, height: 900 });
    const lead = await insertLead({ name: "Ama Synthetic", organization: "Synthetic Test Co", email: "ama.synthetic@example.test" });
    await insertLead({ name: "Kojo Synthetic", organization: "Synthetic Venue", type: "HOST", state: "CONTACTED" });

    await page.goto("/admin");
    await page.screenshot({ path: `docs/screenshots/admin-${width}.png`, fullPage: true });
    await page.goto("/admin/leads");
    await page.screenshot({ path: `docs/screenshots/admin-leads-${width}.png`, fullPage: true });
    await page.goto("/admin/leads?state=BOGUS");
    await page.screenshot({ path: `docs/screenshots/admin-leads-error-${width}.png`, fullPage: true });
    await page.goto(`/admin/leads/${lead.id}`);
    await page.screenshot({ path: `docs/screenshots/admin-lead-detail-${width}.png`, fullPage: true });
  });

  test(`screenshot admin denied at ${width}`, async ({ page, context }) => {
    const s = seed("non-staff");
    await context.addCookies([{ name: s.name, value: s.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/admin");
    await page.screenshot({ path: `docs/screenshots/admin-denied-${width}.png`, fullPage: true });
  });
}
