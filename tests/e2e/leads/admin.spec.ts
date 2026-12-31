import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, test, type BrowserContext } from "@playwright/test";
import { dbInfo } from "./helpers";

// Staff auth against the built app and its disposable database. Google is never contacted: sessions are
// seeded directly with the APP_ENV=test helper (src/modules/identity/testing.ts) via a small script.
type Seeded = { name: string; value: string; email: string };

function seed(kind: "staff" | "non-staff" | "unverified" | "inactive"): Seeded {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", kind], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as Seeded;
}

async function signedIn(context: BrowserContext, kind: Parameters<typeof seed>[0]): Promise<Seeded> {
  const seeded = seed(kind);
  await context.addCookies([{ name: seeded.name, value: seeded.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
  return seeded;
}

test("anonymous /admin redirects to /login with private no-store", async ({ page }) => {
  const response = await page.goto("/admin");
  expect(new URL(page.url()).pathname).toBe("/login");
  expect(response?.status()).toBe(200);
  const raw = await page.request.get("/admin", { maxRedirects: 0 });
  expect(raw.status()).toBe(307);
  expect(raw.headers()["cache-control"]).toContain("no-store");
});

test("/login renders staff-only copy, noindex, and passes axe", async ({ page }) => {
  const response = await page.goto("/login");
  expect(response?.headers()["cache-control"]).toContain("no-store");
  await expect(page.locator("h1")).toHaveText("Staff sign in");
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.getByText(/sign up|create account|register/i)).toHaveCount(0);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("staff sees the admin page with identity, honest copy, Overview, Leads, Outbox, Locations, Inventory, Organizations, Quotes, Bookings, Creatives, Incidents, Delivery, Settlements and Settings in the nav, then signs out", async ({ page, context }) => {
  const seeded = await signedIn(context, "staff");
  const response = await page.goto("/admin");
  expect(response?.headers()["cache-control"]).toContain("no-store");
  await expect(page.locator("h1")).toHaveText("Overview");
  await expect(page.getByText(seeded.email)).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Admin" });
  await expect(nav.getByRole("link")).toHaveText(["Overview", "Leads", "Outbox", "Locations", "Inventory", "Organizations", "Quotes", "Bookings", "Creatives", "Incidents", "Delivery", "Settlements", "Settings"]);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.getByRole("banner").getByRole("link", { name: /admin|login/i })).toHaveCount(0);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL("**/login");
  await page.goto("/admin");
  expect(new URL(page.url()).pathname).toBe("/login");
});

for (const kind of ["non-staff", "unverified", "inactive"] as const) {
  test(`${kind} user sees the denial state`, async ({ page, context }) => {
    await signedIn(context, kind);
    await page.goto("/admin");
    expect(new URL(page.url()).pathname).toBe("/admin");
    await expect(page.locator("h1")).toHaveText("Access denied");
    await expect(page.getByRole("navigation", { name: "Admin" })).toHaveCount(0);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
}

test("a forged session cookie is treated as signed out", async ({ page, context }) => {
  await context.addCookies([{ name: "better-auth.session_token", value: "forged.value", url: dbInfo().origin }]);
  await page.goto("/admin");
  expect(new URL(page.url()).pathname).toBe("/login");
});
