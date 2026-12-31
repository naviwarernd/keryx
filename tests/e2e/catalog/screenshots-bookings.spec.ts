import { expect, test } from "@playwright/test";
import { CATALOG_DB_FILE, createConfirmedBooking, createOrganization, createSellableWall, inDays, recordPayment, signInStaff, verifyFirstPayment } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Every organization, placement, date, payment and incident is a synthetic
// test fixture in a disposable database ("Synthetic ..." names). None of it is real inventory, a real client or a real payment.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`booking screenshots at ${width}`, async ({ page, context }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    await page.setViewportSize({ width, height: 900 });
    const org = await createOrganization(page, "Synthetic Org");
    const { id } = await createSellableWall(page, "Fixture B");
    await createConfirmedBooking(page, org, id, inDays(0), inDays(10));
    await page.screenshot({ path: `docs/screenshots/admin-booking-blocked-${width}.png`, fullPage: true });

    await recordPayment(page, "50000");
    await page.screenshot({ path: `docs/screenshots/admin-booking-payment-reported-${width}.png`, fullPage: true });
    await verifyFirstPayment(page);
    await page.screenshot({ path: `docs/screenshots/admin-booking-partial-${width}.png`, fullPage: true });

    await page.locator("#inc-cause").fill("Synthetic fixture: screen power fault");
    await page.getByRole("button", { name: "Open incident" }).click();
    await expect(page.getByTestId("booking-notice")).toContainText("Incident opened");
    await page.goto("/admin/incidents");
    await page.screenshot({ path: `docs/screenshots/admin-incidents-${width}.png`, fullPage: true });
    await page.goto("/admin/bookings");
    await page.screenshot({ path: `docs/screenshots/admin-bookings-${width}.png`, fullPage: true });
  });
}
