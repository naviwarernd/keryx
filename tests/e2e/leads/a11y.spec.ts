import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import type { BrowserContext, Page } from "@playwright/test";
import { dbInfo, expect, fillAdvertiser, insertLead, leadsByEmail, test } from "./helpers";

// Task 10: axe over every route with the lead flag enabled (public form pages) and every admin page,
// plus keyboard-only form submission. Zero serious or critical violations are allowed.
async function blocking(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help}`);
}

async function signInStaff(context: BrowserContext) {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "staff"], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  const s = JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
  await context.addCookies([{ name: s.name, value: s.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
}

test("public pages with leads enabled have no serious or critical axe violations", async ({ page }) => {
  for (const route of ["/", "/advertise", "/advertise/wall", "/advertise/screens", "/locations", "/partners", "/about", "/contact", "/privacy", "/terms", "/request-quote", "/login"]) {
    await page.goto(route);
    expect(await blocking(page), route).toEqual([]);
  }
});

test("admin pages have no serious or critical axe violations", async ({ page, context }) => {
  await signInStaff(context);
  const lead = await insertLead({ name: "A11y Synthetic" });
  for (const route of ["/admin", "/admin/leads", `/admin/leads/${lead.id}`, "/admin/outbox", "/admin/locations", "/admin/locations/new", "/admin/settings"]) {
    await page.goto(route);
    expect(await blocking(page), route).toEqual([]);
  }
});

test("the advertiser form can be completed and submitted with the keyboard alone", async ({ page, email }) => {
  await page.goto("/request-quote");
  await expect(page.getByRole("button", { name: "Send request" })).toBeEnabled();
  await page.locator("#f-name").focus();
  await page.keyboard.type("Ama Keyboard");
  await page.keyboard.press("Tab");
  await expect(page.locator("#f-organization")).toBeFocused();
  await page.keyboard.type("Keyboard Test Co");
  await page.locator("#f-email").focus();
  await page.keyboard.type(email);
  await page.locator("#f-interest").focus();
  await page.keyboard.press("ArrowDown");
  await page.locator("#f-area").focus();
  await page.keyboard.type("Osu");
  await page.locator("#f-privacyAcknowledged").focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#f-privacyAcknowledged")).toBeChecked();
  await page.getByRole("button", { name: "Send request" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("lead-reference")).toHaveText(/^KX-[A-Z0-9]{8}$/);
  await expect(page.getByTestId("form-success")).toBeFocused();
  expect(await leadsByEmail(email)).toHaveLength(1);
});

test("the honeypot is skipped by Tab and hidden from assistive technology", async ({ page }) => {
  await page.goto("/request-quote");
  const trap = page.locator("#f-trap");
  await expect(trap).toHaveAttribute("name", "fld_q7");
  await expect(trap).toHaveAttribute("autocomplete", "off");
  await expect(trap).toHaveAttribute("tabindex", "-1");
  await expect(page.locator("#f-trap").locator("xpath=..")).toHaveAttribute("aria-hidden", "true");
  const box = await trap.boundingBox();
  expect(box?.x ?? 0).toBeLessThan(0);
});

test("fillAdvertiser stays compatible with the form", async ({ page, email }) => {
  await page.goto("/request-quote");
  await fillAdvertiser(page, email);
  await expect(page.locator("#f-email")).toHaveValue(email);
});
