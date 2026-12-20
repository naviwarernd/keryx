import { expect } from "@playwright/test";
import { expectNoCspViolations, watchCsp } from "../csp";
import { fillAdvertiser, openAdvertiser, test } from "./helpers";
import { signInStaff, LEADS_DB_FILE } from "../catalog/helpers";

// Production build, Turnstile test adapter (the dummy-key widget script is not loaded offline, see docs/04).
test("forms and login load and submit with zero CSP violations", async ({ page, email }) => {
  const collected = await watchCsp(page);
  await expectNoCspViolations(page, "/login", collected);
  await expectNoCspViolations(page, "/partners", collected);
  await expectNoCspViolations(page, "/request-quote", collected, async () => {
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("lead-reference")).toBeVisible();
  });
});

test("admin pages load with zero CSP violations and are no-store", async ({ page, context }) => {
  await signInStaff(context, LEADS_DB_FILE);
  const collected = await watchCsp(page);
  for (const path of ["/admin", "/admin/leads", "/admin/outbox", "/admin/locations", "/admin/settings"]) {
    const response = await page.goto(path);
    expect(response?.headers()["cache-control"], path).toBe("private, no-store");
    await expectNoCspViolations(page, path, collected);
  }
});
