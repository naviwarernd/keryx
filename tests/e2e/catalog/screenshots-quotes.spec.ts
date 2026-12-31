import { expect, test } from "@playwright/test";
import { acceptanceNow, CATALOG_DB_FILE, createDraftQuote, createOrganization, createSellableWall, inDays, sendQuote, signInStaff, SYNTHETIC_LINE } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Every organization, placement, date and price is a synthetic
// test fixture in a disposable database ("Synthetic ..." names). None of it is real inventory or a real quote.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`quote screenshots at ${width}`, async ({ page, context }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    await page.setViewportSize({ width, height: 900 });
    const org = await createOrganization(page, "Synthetic Org");
    const { id } = await createSellableWall(page, "Fixture Q");
    const wall = { placement: id, start: inDays(60), end: inDays(67), ...SYNTHETIC_LINE };

    await page.goto("/admin/quotes/new");
    await page.screenshot({ path: `docs/screenshots/admin-quote-new-${width}.png`, fullPage: true });

    await createDraftQuote(page, org, wall);
    await page.screenshot({ path: `docs/screenshots/admin-quote-draft-${width}.png`, fullPage: true });
    await sendQuote(page);
    await page.getByRole("button", { name: "Place hold" }).click();
    await expect(page.getByTestId("hold-list")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/admin-quote-held-${width}.png`, fullPage: true });
    const held = page.url().split("?")[0] ?? "";

    await createDraftQuote(page, org, { ...wall, start: inDays(63), end: inDays(70) });
    await sendQuote(page);
    await page.getByRole("button", { name: "Place hold" }).click();
    await expect(page.getByTestId("quote-error")).toContainText("Not available");
    await page.screenshot({ path: `docs/screenshots/admin-quote-conflict-${width}.png`, fullPage: true });

    await page.goto(held);
    await page.locator("#c-terms").fill("SYN-TERMS-1");
    await page.locator("#c-ref").fill("SYN-ACCEPT-1");
    await page.locator("#c-received").fill(await acceptanceNow(page));
    await page.getByRole("button", { name: "Confirm booking" }).click();
    await expect(page.getByTestId("booking-reference")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/admin-quote-booking-${width}.png`, fullPage: true });

    await createDraftQuote(page, org, { start: inDays(90), end: inDays(97), ...SYNTHETIC_LINE, scope: "Synthetic prospect wall" });
    await sendQuote(page);
    await expect(page.getByTestId("conditional-banner")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/admin-quote-conditional-${width}.png`, fullPage: true });

    await page.goto("/admin/quotes");
    await page.screenshot({ path: `docs/screenshots/admin-quotes-${width}.png`, fullPage: true });
  });
}
