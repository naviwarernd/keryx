import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { CATALOG_DB_FILE, signInStaff } from "../helpers";

// Runs before anything is created (see playwright.config.ts): the database has no placements at all.
test("with no placements, /admin/inventory is the honest empty state and the nav shows Inventory", async ({ page, context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
  await page.goto("/admin/inventory");
  await expect(page.getByRole("heading", { level: 1, name: "Inventory" })).toBeVisible();
  await expect(page.getByTestId("inventory-empty")).toContainText("No placements yet");
  await expect(page.getByTestId("inventory-ready")).toHaveCount(0);
  await expect(page.getByTestId("expiring-notice")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Inventory" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  if (process.env.SCREENSHOTS) {
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: `docs/screenshots/inventory-empty-${width}.png`, fullPage: true });
    }
  }
});
