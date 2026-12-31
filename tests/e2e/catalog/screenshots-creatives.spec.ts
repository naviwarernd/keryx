import { expect, test } from "@playwright/test";
import { bookingIdFromUrl, CATALOG_DB_FILE, createConfirmedBooking, createOrganization, createSellableWall, inDays, signInStaff, uploadAsNewMember } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Every organization, booking and image is a synthetic test fixture in a disposable
// database ("Synthetic ..." names, a plain image generated in code). None of it is a real client, creative or booking.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`creative screenshots at ${width}`, async ({ page, context }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    await page.setViewportSize({ width, height: 900 });
    const org = await createOrganization(page, "Synthetic Org");
    const { id } = await createSellableWall(page, "Fixture C");
    const url = await createConfirmedBooking(page, org, id, inDays(0), inDays(10));
    const reference = ((await page.getByTestId("booking-heading").textContent()) ?? "").trim();
    const result = await uploadAsNewMember(CATALOG_DB_FILE, bookingIdFromUrl(url));
    expect(result.completeStatus).toBe(200);

    await page.goto("/admin/creatives");
    await page.screenshot({ path: `docs/screenshots/admin-creatives-queue-${width}.png`, fullPage: true });
    await page.goto(url);
    await page.screenshot({ path: `docs/screenshots/admin-booking-creative-${width}.png`, fullPage: true });

    await page.goto("/admin/creatives");
    // Scope to this test's booking: the 360 and 1440 runs share one queue.
    const item = page.locator("li", { has: page.getByRole("link", { name: reference }) }).first();
    await item.getByLabel(/Clearance reference/).fill("NOT_APPLICABLE");
    await item.getByRole("button", { name: "Approve" }).click();
    await expect(page.getByTestId("creative-notice")).toContainText("Creative approved");
    await page.screenshot({ path: `docs/screenshots/admin-creatives-approved-${width}.png`, fullPage: true });
  });
}
