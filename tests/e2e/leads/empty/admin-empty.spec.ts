import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { dbInfo } from "../helpers";

// Runs in its own project before any lead exists (see playwright.config.ts), so the counters are truly zero.
function seedStaff() {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "staff"], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
}

test("with no leads, overview shows real zeros and an actionable empty state; leads list says so", async ({ page, context }) => {
  const s = seedStaff();
  await context.addCookies([{ name: s.name, value: s.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);

  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "No leads yet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open the quote form" })).toBeVisible();
  await expect(page.locator("dt", { hasText: /^All leads$/ }).locator("xpath=following-sibling::dd")).toHaveText("0");
  await expect(page.locator("dt", { hasText: /^Last 30 days$/ }).locator("xpath=following-sibling::dd")).toHaveText("0");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  if (process.env.SCREENSHOTS) {
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: `docs/screenshots/admin-empty-${width}.png`, fullPage: true });
    }
  }

  await page.goto("/admin/leads");
  await expect(page.getByRole("heading", { name: "No leads yet" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
