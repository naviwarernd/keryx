import { expect, test } from "@playwright/test";
import { addWall, CATALOG_DB_FILE, createPublished, createSite, signInStaff, uniq, verifyReadiness } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. The empty /locations shots come from empty/locations-empty.spec.ts.
// Synthetic test fixtures in a disposable database. None of this is shown on the real site.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`catalog screenshots at ${width}`, async ({ page, context }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    await page.setViewportSize({ width, height: 900 });

    // Readiness failure: one check verified, five missing, so the preview lists what blocks publication.
    const siteSlug = uniq("shot-site");
    const slug = uniq("shot-wall");
    const siteId = await createSite(page, siteSlug);
    await verifyReadiness(page, "RIGHTS");
    await addWall(page, slug, `Synthetic wall ${slug}`);
    await expect(page.getByTestId(`preview-${slug}`)).toContainText("Not ready to publish");
    await page.getByTestId(`preview-${slug}`).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `docs/screenshots/catalog-readiness-failure-${width}.png`, fullPage: true });
    expect(siteId).not.toBe("");

    // Editor with a fully ready, published placement.
    const f = await createPublished(page, { area: "Osu", label: "Fixture A" });
    await page.goto(`/admin/locations/${f.siteId}`);
    await page.screenshot({ path: `docs/screenshots/catalog-editor-${width}.png`, fullPage: true });

    await page.goto("/admin/locations");
    await page.screenshot({ path: `docs/screenshots/catalog-admin-locations-${width}.png`, fullPage: true });
    await page.goto("/admin/settings");
    await page.screenshot({ path: `docs/screenshots/catalog-settings-${width}.png`, fullPage: true });

    await page.goto("/locations");
    await page.screenshot({ path: `docs/screenshots/catalog-locations-populated-${width}.png`, fullPage: true });
    await page.goto(f.url);
    await page.screenshot({ path: `docs/screenshots/catalog-location-detail-${width}.png`, fullPage: true });
  });
}
