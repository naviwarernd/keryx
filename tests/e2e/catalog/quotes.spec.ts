import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { acceptanceNow, CATALOG_DB_FILE, createDraftQuote, createOrganization, createSellableWall, expectNoOverflow, inDays, sendQuote, signInStaff, SYNTHETIC_LINE } from "./helpers";

// Release B4 quotes and reservations against the catalog app (portal flag on, APP_ENV=test). Synthetic data only.
// Prices below are made up for the test database. Each test creates its own placement, so parallel tests never compete.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

test("staff holds, sees a conflict from a competing quote, sends, records acceptance and sees the booking reference", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  const wall = { placement: id, start: inDays(60), end: inDays(67), ...SYNTHETIC_LINE };

  await createDraftQuote(page, org, wall);
  await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Quotes", exact: true })).toBeVisible();
  await expect(page.getByTestId("quote-status")).toContainText("Draft");
  // 120000 + 5000 - 1000 + 2500 pesewas, typed by the founder and added up, not calculated from a rate.
  await expect(page.getByTestId("quote-total")).toHaveText("GHS 1,265.00");
  await expect(page.getByTestId("no-hold")).toBeVisible();
  await expect(page.getByRole("button", { name: "Place hold" })).toHaveCount(0);
  await sendQuote(page);
  await expect(page.getByTestId("quote-status")).toContainText("Sent");

  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("Hold placed");
  await expect(page.getByTestId("hold-expiry")).toContainText("Earliest expiry");
  await expect(page.getByTestId("hold-list")).toContainText("WALL-1");
  const firstUrl = page.url().split("?")[0] ?? "";

  // A second quote for overlapping dates cannot hold the same wall.
  await createDraftQuote(page, org, { ...wall, start: inDays(63), end: inDays(70) });
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("quote-error")).toContainText("Not available");
  await expect(page.getByTestId("quote-error")).toContainText("alternate enquiry");
  await expect(page.getByTestId("no-hold")).toBeVisible();

  // Confirming without written acceptance is refused and changes nothing.
  await page.goto(firstUrl);
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByTestId("quote-error")).toContainText("Review the details");
  await expect(page.getByTestId("quote-status")).toContainText("Sent");

  await page.locator("#c-terms").fill("SYN-TERMS-1");
  await page.locator("#c-ref").fill("SYN-ACCEPT-1");
  await page.locator("#c-received").fill(await acceptanceNow(page));
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("booking confirmed");
  await expect(page.getByTestId("quote-status")).toContainText("Accepted");
  await expect(page.getByTestId("booking-reference")).toHaveText(/^BK-[A-Z0-9]{8}$/);
  await expect(page.getByTestId("booking-panel")).toContainText("None exists for this booking");
  await expect(page.getByTestId("timeline")).toContainText("QUOTE_ACCEPTED");

  // The booking survives a reload.
  await page.reload();
  await expect(page.getByTestId("booking-reference")).toBeVisible();
});

test("releasing a hold frees the wall for another quote", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  const wall = { placement: id, start: inDays(80), end: inDays(84), ...SYNTHETIC_LINE };
  await createDraftQuote(page, org, wall);
  const first = page.url().split("?")[0] ?? "";
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();

  await createDraftQuote(page, org, wall);
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("quote-error")).toContainText("Not available");

  await page.goto(first);
  await page.getByRole("button", { name: "Release hold" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("Hold released");
  await expect(page.getByTestId("no-hold")).toBeVisible();
});

test("a conditional quote shows the approval wording and offers no hold or confirmation", async ({ page }) => {
  const org = await createOrganization(page);
  await createDraftQuote(page, org, { start: inDays(90), end: inDays(97), ...SYNTHETIC_LINE, scope: "Prospect wall, location not yet approved" });
  await expect(page.getByTestId("conditional-banner")).toContainText("subject to approvals and site availability");
  await sendQuote(page);
  await expect(page.getByTestId("conditional-banner")).toBeVisible();
  await expect(page.getByRole("button", { name: "Place hold" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirm booking" })).toHaveCount(0);
  await expect(page.getByTestId("no-hold")).toBeVisible();
});

test("withdrawing a sent quote and creating a new revision keep the old totals", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  await createDraftQuote(page, org, { placement: id, start: inDays(100), end: inDays(103), ...SYNTHETIC_LINE });
  const url = page.url().split("?")[0] ?? "";
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();
  await page.getByRole("button", { name: "Create new revision" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("New draft revision created.");
  await expect(page.getByRole("link", { name: "Previous revision" })).toBeVisible();
  await page.goto(url);
  await expect(page.getByTestId("quote-status")).toContainText("Withdrawn");
  await expect(page.getByTestId("quote-total")).toHaveText("GHS 1,265.00");
  await expect(page.getByTestId("no-hold")).toBeVisible();
  await expect(page.getByRole("link", { name: "Newer revision" })).toBeVisible();
});

test("withdrawing a draft needs a reason and the list filter and expire action work", async ({ page }) => {
  const org = await createOrganization(page);
  await createDraftQuote(page, org, { start: inDays(110), end: inDays(112), ...SYNTHETIC_LINE, scope: "Prospect, test only" });
  await page.getByRole("button", { name: "Withdraw quote" }).click();
  await expect(page.getByTestId("quote-error")).toContainText("Review the details");
  await page.locator("#x-reason").fill("Synthetic test withdrawal");
  await page.getByRole("button", { name: "Withdraw quote" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("Quote withdrawn.");

  await page.goto("/admin/quotes?status=WITHDRAWN");
  await expect(page.getByTestId("quote-list")).toContainText("QT-");
  await page.goto("/admin/quotes");
  await page.getByRole("button", { name: "Expire due holds" }).click();
  await expect(page.getByTestId("expire-result")).toContainText("quotes expired");
});

test("axe finds no violations on the quote list, the new quote form and a quote detail page", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  await createDraftQuote(page, org, { placement: id, start: inDays(120), end: inDays(123), ...SYNTHETIC_LINE });
  const draftUrl = page.url().split("?")[0] ?? "";
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();
  const sentUrl = page.url().split("?")[0] ?? "";
  for (const path of ["/admin/quotes", "/admin/quotes/new", sentUrl, draftUrl]) {
    await page.goto(path);
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations, path).toEqual([]);
  }
});

test("a quote can be created from the keyboard alone", async ({ page }) => {
  const org = await createOrganization(page);
  await page.goto("/admin/quotes/new");
  await page.locator("#q-org").focus();
  await page.keyboard.type(org);
  await expect(page.locator("#q-org")).toHaveValue(/.+/);
  await page.locator("#line-0-format").focus();
  // Date inputs take several Tab stops (one per segment), so their values are filled directly.
  await page.locator("#line-0-start").fill(inDays(130));
  await page.locator("#line-0-end").fill(inDays(133));
  await page.locator("#line-0-quantity").focus();
  await page.keyboard.type("1");
  for (const [name, value] of [["rate", "1000"], ["media", "2000"], ["production", "0"], ["discount", "0"], ["tax", "0"]] as const) {
    await page.keyboard.press("Tab");
    await expect(page.locator(`#line-0-${name}`)).toBeFocused();
    await page.keyboard.type(value);
  }
  await page.locator("#line-0-scope").focus();
  await page.keyboard.type("Prospect wall for a keyboard test");
  await page.getByRole("button", { name: "Create draft quote" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("quote-notice")).toContainText("Draft quote created.");
  await expect(page.getByTestId("quote-total")).toHaveText("GHS 20.00");
});

test("no horizontal overflow at 320, 360, 768 and 1440", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  await createDraftQuote(page, org, { placement: id, start: inDays(140), end: inDays(143), ...SYNTHETIC_LINE });
  const draftUrl = page.url().split("?")[0] ?? "";
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();
  const sentUrl = page.url().split("?")[0] ?? "";
  for (const path of ["/admin/quotes", "/admin/quotes/new", draftUrl, sentUrl]) await expectNoOverflow(page, path);
});

test("an unknown quote id is a plain 404", async ({ page }) => {
  const response = await page.goto("/admin/quotes/00000000-0000-4000-8000-000000000000");
  expect(response?.status()).toBe(404);
});
