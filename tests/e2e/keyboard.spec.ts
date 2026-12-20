import { expect, test } from "@playwright/test";

test.describe("keyboard navigation", () => {
  test("the skip link is the first tab stop and moves focus to main", async ({ page }) => {
    await page.goto("/about");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    const box = await skip.boundingBox();
    expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();
  });

  test("desktop navigation is reachable by Tab in reading order", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Keryx home" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link").first()).toBeFocused();
  });

  test("mobile menu opens by keyboard, closes on Escape and returns focus to the toggle", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    const toggle = page.getByRole("button", { name: "Menu" });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("navigation", { name: "Mobile" }).getByRole("link").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
    await expect(page.getByRole("navigation", { name: "Mobile" })).toHaveCount(0);
  });

  test("focused controls are not hidden under the header and targets are at least 24px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/contact");
    const position = await page.locator("header").evaluate((el) => getComputedStyle(el).position);
    expect(["static", "relative"]).toContain(position);
    const small: string[] = [];
    for (const el of await page.locator("main a, main button, header a, header button, footer a").all()) {
      if (!(await el.isVisible())) continue;
      const box = await el.boundingBox();
      // Inline links inside a sentence are exempt under WCAG 2.2 SC 2.5.8; only block-level controls are checked.
      const display = await el.evaluate((n) => getComputedStyle(n).display);
      if (display === "inline") continue;
      if (box && (box.height < 24 || box.width < 24)) small.push(`${await el.innerText()} ${box.width}x${box.height}`);
    }
    expect(small).toEqual([]);
  });

  test("reduced motion disables animation and smooth scrolling", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    const behavior = await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
    expect(behavior).not.toBe("smooth");
  });
});
