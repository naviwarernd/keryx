import { expect, test } from "@playwright/test";
import { addWall, CATALOG_DB_FILE, createPublished, createSite, inDays, placementId, signInStaff, uniq } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. The empty list shot comes from empty/inventory-empty.spec.ts.
// Synthetic fixtures in a disposable database. None of this is real inventory.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`inventory screenshots at ${width}`, async ({ page, context }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    await page.setViewportSize({ width, height: 900 });

    const blockedSlug = uniq("shot-wall");
    await createSite(page, uniq("shot-site"));
    await addWall(page, blockedSlug, `Synthetic wall ${blockedSlug}`);
    await page.goto(`/admin/inventory/${await placementId(CATALOG_DB_FILE, blockedSlug)}`);
    await expect(page.getByTestId("inventory-blocked")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/inventory-blocked-${width}.png`, fullPage: true });

    const f = await createPublished(page, { format: "SCREEN", validUntil: inDays(10), label: "Fixture B" });
    const id = await placementId(CATALOG_DB_FILE, f.slug);
    await page.goto(`/admin/inventory/${id}`);
    await page.locator("#cap-paid").fill("3");
    await page.locator("#cap-host").fill("1");
    await page.getByLabel("Open ended (no first day)").check();
    await page.getByLabel("Open ended (no last day)").check();
    await page.getByRole("button", { name: "Save capacity" }).click();
    await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
    await page.screenshot({ path: `docs/screenshots/inventory-editor-${width}.png`, fullPage: true });

    await page.goto("/admin/inventory");
    await expect(page.getByTestId("expiring-notice")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/inventory-list-${width}.png`, fullPage: true });
  });
}
