import { test } from "@playwright/test";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e tests/e2e/screenshots.spec.ts
const SHOTS = [
  ["home", "/"],
  ["advertise", "/advertise"],
  ["locations", "/locations"],
  ["partners", "/partners"],
  // Flags-off build: the disabled mode of the enquiry pages.
  ["request-quote-disabled", "/request-quote"],
  ["login", "/login"],
] as const;

test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 768, 1440]) {
  for (const [name, route] of SHOTS) {
    test(`screenshot ${name} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(route);
      await page.screenshot({ path: `docs/screenshots/${name}-${width}.png`, fullPage: true });
    });
  }
}

// Synthetic error states: the 404 page is a real unknown route; the root error page (global-error.tsx) is reached by
// truncating the RSC payload of one client-side navigation, so no test-only route exists in the app.
for (const width of [360, 1440]) {
  test(`screenshot not-found at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/this-page-does-not-exist");
    await page.screenshot({ path: `docs/screenshots/not-found-${width}.png`, fullPage: true });
  });

  test(`screenshot global error page at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await page.route("**/about?_rsc=*", async (route) => {
      const real = await route.fetch();
      const text = await real.text();
      await route.fulfill({ response: real, body: text.slice(0, Math.floor(text.length * 0.6)) });
    });
    await page.evaluate(() => {
      const link = document.querySelector<HTMLAnchorElement>('main a[href="/about"], footer a[href="/about"], header a[href="/about"]');
      link?.click();
    });
    await page.getByRole("heading", { name: "Something went wrong" }).waitFor({ timeout: 10_000 });
    await page.screenshot({ path: `docs/screenshots/error-global-${width}.png`, fullPage: true });
  });
}
