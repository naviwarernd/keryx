import { test } from "@playwright/test";
import { fillAdvertiser, fillPartner, openAdvertiser, openPartner, randomIp } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e tests/e2e/leads/screenshots-forms.spec.ts
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test.describe(`form states at ${width}`, () => {
    test.use({ viewport: { width, height: 900 }, extraHTTPHeaders: { "x-real-ip": randomIp() } });

    test("advertiser empty, error and success", async ({ page }) => {
      await openAdvertiser(page);
      await page.screenshot({ path: `docs/screenshots/request-quote-empty-${width}.png`, fullPage: true });
      await page.getByRole("button", { name: "Send request" }).click();
      await page.getByTestId("error-summary").waitFor();
      await page.screenshot({ path: `docs/screenshots/request-quote-error-${width}.png`, fullPage: true });
      await fillAdvertiser(page, `screenshot-${width}-a@example.test`);
      await page.getByRole("button", { name: "Send request" }).click();
      await page.getByTestId("lead-reference").waitFor();
      await page.screenshot({ path: `docs/screenshots/request-quote-success-${width}.png`, fullPage: true });
    });

    test("partner empty, error and success", async ({ page }) => {
      await openPartner(page);
      await page.locator("#enquire").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `docs/screenshots/partners-form-empty-${width}.png`, fullPage: true });
      await page.getByRole("button", { name: "Send enquiry" }).click();
      await page.getByTestId("error-summary").waitFor();
      await page.screenshot({ path: `docs/screenshots/partners-form-error-${width}.png`, fullPage: true });
      await fillPartner(page, `screenshot-${width}-p@example.test`);
      await page.getByRole("button", { name: "Send enquiry" }).click();
      await page.getByTestId("lead-reference").waitFor();
      await page.screenshot({ path: `docs/screenshots/partners-form-success-${width}.png`, fullPage: true });
    });
  });
}
