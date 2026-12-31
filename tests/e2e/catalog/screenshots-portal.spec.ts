import { expect, test } from "@playwright/test";
import { bookingIdFromUrl, CATALOG_DB_FILE, createConfirmedBooking, createOrganization, createSellableWall, inDays, memberBrowser, organizationOfBookingRow, signInStaff, syntheticPng } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Every organization, booking and image is a synthetic test fixture in a disposable
// database ("Synthetic ..." names, a plain image generated in code). None of it is a real client, creative or booking.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`portal screenshots at ${width}`, async ({ page, context, browser }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    const org = await createOrganization(page, "Synthetic Org");
    const { id: placement } = await createSellableWall(page, "Fixture P");
    const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10));
    const id = bookingIdFromUrl(url);
    const m = await memberBrowser(browser, CATALOG_DB_FILE, await organizationOfBookingRow(CATALOG_DB_FILE, id));
    await m.page.setViewportSize({ width, height: 900 });

    await m.page.goto("/portal");
    await m.page.screenshot({ path: `docs/screenshots/portal-campaigns-${width}.png`, fullPage: true });
    await m.page.goto(`/portal/bookings/${id}`);
    await m.page.screenshot({ path: `docs/screenshots/portal-overview-${width}.png`, fullPage: true });
    await m.page.goto(`/portal/bookings/${id}?tab=creative`);
    await m.page.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng(320, 180) });
    await m.page.getByLabel(/I confirm I hold the rights/).check();
    await m.page.getByRole("button", { name: "Upload creative" }).click();
    await expect(m.page.getByTestId("creative-version")).toBeVisible();
    await m.page.screenshot({ path: `docs/screenshots/portal-creative-${width}.png`, fullPage: true });
    await m.page.goto(`/portal/bookings/${id}?tab=delivery`);
    await m.page.screenshot({ path: `docs/screenshots/portal-delivery-${width}.png`, fullPage: true });
    await m.page.goto(`/portal/bookings/${id}?tab=invoice`);
    await m.page.screenshot({ path: `docs/screenshots/portal-invoice-${width}.png`, fullPage: true });
    await m.context.close();
  });
}
