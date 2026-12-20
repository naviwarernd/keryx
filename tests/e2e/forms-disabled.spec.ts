import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// Runs against the flags-off build (ENABLE_PUBLIC_LEADS=false, no database).
test.describe("disabled mode", () => {
  test("/request-quote shows the maintenance copy and no form or success", async ({ page }) => {
    await page.goto("/request-quote");
    await expect(page.getByRole("heading", { level: 1, name: "Enquiries are not open yet" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("nothing you type on this site is sent to us");
    await expect(page.locator("main form")).toHaveCount(0);
    await expect(page.locator("main input, main textarea, main select")).toHaveCount(0);
    await expect(page.getByTestId("form-success")).toHaveCount(0);
    await expect(page.getByTestId("lead-reference")).toHaveCount(0);
    await expect(page.locator('a[href^="mailto:"]')).toHaveCount(0);
    await expect(page.locator('a[href*="wa.me"]')).toHaveCount(0);
  });

  test("/partners shows the information and disabled copy, no form", async ({ page }) => {
    await page.goto("/partners");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Tell us about your wall or venue" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("Host enquiries are not open yet");
    await expect(page.locator("main form")).toHaveCount(0);
  });

  test("the API refuses submissions with 503 when the flag is off", async ({ request }) => {
    const response = await request.post("/api/v1/leads", {
      headers: { origin: "http://127.0.0.1:3100", "idempotency-key": "disabled-mode-key-1" },
      data: { type: "HOST" },
    });
    expect(response.status()).toBe(503);
  });

  test("disabled pages have no serious axe violations and load no third-party script", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      if (!r.url().startsWith("http://127.0.0.1")) external.push(r.url());
    });
    for (const route of ["/request-quote", "/partners"]) {
      await page.goto(route);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    }
    expect(external).toEqual([]);
  });
});
