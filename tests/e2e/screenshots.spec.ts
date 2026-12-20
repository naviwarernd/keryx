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
