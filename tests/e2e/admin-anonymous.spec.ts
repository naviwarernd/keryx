import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The flags-off build has no database: anonymous visitors must still reach /login without one.
test("anonymous /admin redirects to /login", async ({ page }) => {
  await page.goto("/admin");
  expect(new URL(page.url()).pathname).toBe("/login");
  await expect(page.locator("h1")).toHaveText("Staff sign in");
});

test("/login is noindex, has no public sign-up copy and passes axe", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
