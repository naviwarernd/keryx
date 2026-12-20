import AxeBuilder from "@axe-core/playwright";
import { expect, fillAdvertiser, fillPartner, leadsByEmail, openAdvertiser, openPartner, test } from "./helpers";

const REFERENCE = /^KX-[A-Z0-9]{8}$/;
const FORBIDDEN_COPY = /\b(booked|confirmed|reserved)\b|within \d+|hours?\b.*respond|24 hours/i;

test.describe("advertiser form", () => {
  test("a valid submission stores exactly one lead and shows the server reference", async ({ page, email }) => {
    await openAdvertiser(page);
    await expect(page.locator("#f-marketingOptIn")).not.toBeChecked();
    await fillAdvertiser(page, email);
    await page.getByRole("button", { name: "Send request" }).click();

    const reference = page.getByTestId("lead-reference");
    await expect(reference).toHaveText(REFERENCE);
    await expect(page.getByTestId("form-success")).toBeFocused();
    await expect(page.getByTestId("form-success")).toContainText("Thanks. Your request has been received.");
    await expect(page.getByTestId("form-success")).toContainText("We'll review the details and contact you using the method you provided.");
    expect(await page.getByRole("main").innerText()).not.toMatch(FORBIDDEN_COPY);

    const rows = await leadsByEmail(email);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "ADVERTISER", marketing_opt_in_at: null });
    expect(rows[0]?.reference).toBe(await reference.innerText());
  });

  test("marketing opt-in is stored only when ticked", async ({ page, email }) => {
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await page.locator("#f-marketingOptIn").check();
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("lead-reference")).toHaveText(REFERENCE);
    expect((await leadsByEmail(email))[0]?.marketing_opt_in_at).not.toBeNull();
  });

  test("invalid submit shows inline errors and a focused summary, and sends nothing", async ({ page }) => {
    const posts: string[] = [];
    page.on("request", (r) => r.method() === "POST" && r.url().includes("/api/v1/leads") && posts.push(r.url()));
    await openAdvertiser(page);
    await page.getByRole("button", { name: "Send request" }).click();

    const summary = page.getByTestId("error-summary");
    await expect(summary).toBeFocused();
    await expect(summary).toContainText("There is a problem");
    for (const id of ["name", "organization", "email", "interest", "area", "privacyAcknowledged"]) {
      const control = page.locator(`#f-${id}`);
      await expect(control).toHaveAttribute("aria-invalid", "true");
      const describedBy = await control.getAttribute("aria-describedby");
      expect(describedBy).toContain(`f-${id}-error`);
      await expect(page.locator(`#f-${id}-error`)).toBeVisible();
      await expect(summary.locator(`a[href="#f-${id}"]`)).toBeVisible();
    }
    // The first summary link moves focus to its field.
    await summary.locator("a").first().click();
    await expect(page.locator("#f-name")).toBeFocused();
    expect(posts).toHaveLength(0);
  });

  test("conditional rules: channel needs matching contact, dates come in pairs, area or location", async ({ page, email }) => {
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await page.locator("#f-area").fill("");
    await page.locator("#f-channel").selectOption("PHONE");
    await page.locator("#f-preferredStart").fill("2031-03-01");
    await page.getByRole("button", { name: "Send request" }).click();
    const summary = page.getByTestId("error-summary");
    await expect(summary).toBeFocused();
    await expect(page.locator("#f-channel-error")).toContainText("phone number");
    await expect(page.locator("#f-preferredEndExclusive-error")).toContainText("both dates");
    await expect(page.locator("#f-area-error")).toBeVisible();
    expect(await leadsByEmail(email)).toHaveLength(0);
  });

  test("honeypot hit shows a generic error and stores nothing", async ({ page, email }) => {
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await expect(page.locator("#f-honeypot")).toHaveAttribute("tabindex", "-1");
    await expect(page.locator("#f-honeypot").locator("xpath=..")).toHaveAttribute("aria-hidden", "true");
    await page.locator("#f-honeypot").fill("https://spam.example", { force: true });
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("error-summary")).toContainText("We could not send this form");
    await expect(page.getByTestId("lead-reference")).toHaveCount(0);
    expect(await leadsByEmail(email)).toHaveLength(0);
  });

  test("pending state disables the button, then retry after a lost response reuses the key and stores one lead", async ({ page, email }) => {
    const keys: string[] = [];
    let attempt = 0;
    await page.route("**/api/v1/leads", async (route) => {
      keys.push((await route.request().headerValue("idempotency-key")) ?? "");
      attempt += 1;
      if (attempt === 1) {
        // The server stores the lead, but the browser never sees the answer.
        await route.fetch();
        await route.abort("timedout");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.continue();
    });
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    const submit = page.getByRole("button", { name: "Send request" });
    await submit.click();

    const summary = page.getByTestId("error-summary");
    await expect(summary).toBeFocused();
    await expect(summary).toContainText("could not reach the server");
    await expect(page.locator("#f-name")).toHaveValue("Ama Synthetic");
    expect(await page.evaluate(() => window.sessionStorage.getItem("keryx.idempotency.ADVERTISER"))).toContain(keys[0]);

    await submit.click();
    await expect(page.getByRole("button", { name: "Sending..." })).toBeDisabled();
    await expect(page.locator("form")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByTestId("lead-reference")).toHaveText(REFERENCE);

    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    const rows = await leadsByEmail(email);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reference).toBe(await page.getByTestId("lead-reference").innerText());
    expect(await page.evaluate(() => window.sessionStorage.getItem("keryx.idempotency.ADVERTISER"))).toBeNull();
  });

  test("changing the details after a failure uses a new key", async ({ page, email }) => {
    const keys: string[] = [];
    let attempt = 0;
    await page.route("**/api/v1/leads", async (route) => {
      keys.push((await route.request().headerValue("idempotency-key")) ?? "");
      attempt += 1;
      if (attempt === 1) return route.fulfill({ status: 503, headers: { "retry-after": "60" }, json: { error: { code: "SERVICE_UNAVAILABLE", message: "x" } } });
      return route.continue();
    });
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("error-summary")).toContainText("temporarily unavailable");
    await page.locator("#f-organization").fill("Synthetic Test Co Two");
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("lead-reference")).toHaveText(REFERENCE);
    expect(keys[1]).not.toBe(keys[0]);
  });

  test("429 shows Retry-After based text and keeps the form usable", async ({ page, email }) => {
    await page.route("**/api/v1/leads", (route) =>
      route.fulfill({ status: 429, headers: { "retry-after": "600" }, json: { error: { code: "RATE_LIMITED", message: "Too many requests." } } }),
    );
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await page.getByRole("button", { name: "Send request" }).click();
    const summary = page.getByTestId("error-summary");
    await expect(summary).toBeFocused();
    await expect(summary).toContainText("Please try again in about 10 minutes.");
    await expect(page.getByRole("button", { name: "Send request" })).toBeEnabled();
    await expect(page.getByTestId("lead-reference")).toHaveCount(0);
  });

  test("a 201 without a valid reference is never shown as success", async ({ page, email }) => {
    await page.route("**/api/v1/leads", (route) => route.fulfill({ status: 201, json: { data: { received: true } } }));
    await openAdvertiser(page);
    await fillAdvertiser(page, email);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("error-summary")).toBeVisible();
    await expect(page.getByTestId("form-success")).toHaveCount(0);
  });

  test("only known UTM keys are sent, no referrer, and utm_source is stored", async ({ page, email }) => {
    let body = "";
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().includes("/api/v1/leads")) body = r.postData() ?? "";
    });
    await page.goto("/request-quote?utm_source=newsletter&utm_medium=email&utm_term=shoes&utm_campaign=a@b.com&email=leak@example.test", {
      referer: "https://referrer.example/private?token=1",
    });
    await expect(page.getByRole("button", { name: "Send request" })).toBeEnabled();
    await fillAdvertiser(page, email);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("lead-reference")).toHaveText(REFERENCE);
    const parsed = JSON.parse(body) as { utm?: Record<string, string> };
    expect(parsed.utm).toEqual({ source: "newsletter", medium: "email" });
    expect(body).not.toContain("referrer.example");
    expect(body).not.toContain("leak@example.test");
    expect((await leadsByEmail(email))[0]?.utm_source).toBe("newsletter");
  });

  test("format query preselects a valid format only; placement is ignored while inventory is off", async ({ page }) => {
    await page.goto("/request-quote?format=screen&placement=anything");
    await expect(page.locator("#f-interest")).toHaveValue("SCREEN");
    await expect(page.locator("#f-placementId")).toHaveCount(0);
    await page.goto("/request-quote?format=billboard");
    await expect(page.locator("#f-interest")).toHaveValue("");
  });

  test("controls are at least 48px tall and no third-party script loads", async ({ page }) => {
    const external: string[] = [];
    page.on("request", (r) => {
      if (!r.url().startsWith("http://127.0.0.1")) external.push(r.url());
    });
    await page.setViewportSize({ width: 360, height: 800 });
    await openAdvertiser(page);
    const controls = page.locator("main input:visible:not([type=checkbox]), main select:visible, main button:visible");
    const count = await controls.count();
    expect(count).toBeGreaterThan(5);
    for (let i = 0; i < count; i++) {
      const box = await controls.nth(i).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(47.5);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.goto("/");
    expect(external).toEqual([]);
    expect(await page.locator("script[src*='cloudflare']").count()).toBe(0);
  });

  test("axe: no serious or critical violations (empty and error states)", async ({ page }) => {
    await openAdvertiser(page);
    const scan = () => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    let results = await scan();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`)).toEqual([]);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByTestId("error-summary")).toBeFocused();
    results = await scan();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`)).toEqual([]);
  });
});

test.describe("partner form", () => {
  test("a valid submission stores one HOST lead and shows a reference", async ({ page, email }) => {
    await openPartner(page);
    await fillPartner(page, email);
    await page.getByRole("button", { name: "Send enquiry" }).click();
    await expect(page.getByTestId("lead-reference")).toHaveText(REFERENCE);
    expect(await page.getByRole("main").innerText()).not.toMatch(FORBIDDEN_COPY);
    const rows = await leadsByEmail(email);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: "HOST", host_type: "WALL_OWNER" });
  });

  test("required partner fields are reported with a focused summary", async ({ page }) => {
    await openPartner(page);
    await page.getByRole("button", { name: "Send enquiry" }).click();
    await expect(page.getByTestId("error-summary")).toBeFocused();
    for (const id of ["name", "organization", "email", "hostType", "venueCategory", "area", "privacyAcknowledged"]) {
      await expect(page.locator(`#f-${id}`)).toHaveAttribute("aria-invalid", "true");
    }
  });

  test("axe: no serious or critical violations (empty and error states)", async ({ page }) => {
    await openPartner(page);
    const scan = () => new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    let results = await scan();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`)).toEqual([]);
    await page.getByRole("button", { name: "Send enquiry" }).click();
    await expect(page.getByTestId("error-summary")).toBeFocused();
    results = await scan();
    expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help} ${v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`)).toEqual([]);
  });
});

test.describe("contact and consent", () => {
  test("privacy acknowledgement links to the draft privacy page", async ({ page }) => {
    await openAdvertiser(page);
    const link = page.getByRole("link", { name: /privacy notice \(draft/ });
    await expect(link).toHaveAttribute("href", "/privacy");
    await expect(page.locator("#f-privacyAcknowledged")).not.toBeChecked();
  });
});
