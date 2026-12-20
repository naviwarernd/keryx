import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { signInStaff, CATALOG_DB_FILE } from "../helpers";

// Runs before anything is created (see playwright.config.ts): the catalog database has no sites at all.
test("with the flag on and no published placements, /locations is the honest empty state", async ({ page }) => {
  await page.goto("/locations");
  await expect(page.getByTestId("locations-empty")).toContainText("assessing our first locations");
  await expect(page.getByTestId("locations-list")).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  if (process.env.SCREENSHOTS) {
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: `docs/screenshots/catalog-locations-empty-${width}.png`, fullPage: true });
    }
  }
});

test("the admin locations list is empty and actionable, with no seeded sites", async ({ page, context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
  await page.goto("/admin/locations");
  await expect(page.getByTestId("admin-locations-empty")).toContainText("No sites yet");
  await expect(page.getByRole("link", { name: "New site" })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
