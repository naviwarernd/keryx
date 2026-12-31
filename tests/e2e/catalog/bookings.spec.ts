import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { approveCreativeForBooking, CATALOG_DB_FILE, createConfirmedBooking, createDraftQuote, createOrganization, createSellableWall, expectNoOverflow, inDays, recordPayment, sendQuote, signInStaff, SYNTHETIC_LINE, verifyFirstPayment } from "./helpers";

// Release B5 bookings, invoices, payments, scheduling gates, activation, incidents and cancellation against the catalog app
// (portal flag on, APP_ENV=test). Synthetic data only. Each test makes its own wall so parallel tests never compete.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

test("staff confirms a quote, records and verifies payments, passes the gates, schedules, activates and handles an incident", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  const bookingUrl = await createConfirmedBooking(page, org, id, inDays(0), inDays(10));

  // The booking and exactly one invoice exist, with the quote total copied over.
  await expect(page.getByTestId("booking-status")).toContainText("Confirmed");
  await expect(page.getByTestId("invoice-ISSUED")).toContainText("INV-");
  await expect(page.getByTestId("invoice-ISSUED")).toContainText("GHS 1,265.00");
  await expect(page.getByTestId("payment-status")).toContainText("Unpaid");
  await expect(page.getByTestId("blockers-SCHEDULED")).toContainText("payment not paid");
  await expect(page.getByTestId("blockers-SCHEDULED")).toContainText("creative not approved");
  await expect(page.getByTestId("blockers-SCHEDULED")).toContainText("schedule not recorded");
  await expect(page.getByRole("button", { name: "Schedule booking" })).toHaveCount(0);

  // A reported payment does not count; verification needs the explicit confirmation.
  await recordPayment(page, "50000");
  await expect(page.getByTestId("payment-REPORTED")).toContainText("Reported, not verified");
  await expect(page.getByTestId("payment-status")).toContainText("Unpaid");
  await page.getByRole("form", { name: /^Verify payment/ }).first().getByRole("button", { name: "Verify payment" }).click();
  await expect(page.getByTestId("booking-error")).toContainText("Review the details");
  await verifyFirstPayment(page);
  await expect(page.getByTestId("payment-status")).toContainText("Partly paid");
  await expect(page.getByTestId("blockers-SCHEDULED")).toContainText("payment not paid");

  await recordPayment(page, "76500");
  await verifyFirstPayment(page);
  await expect(page.getByTestId("payment-status")).toContainText("Paid");
  await expect(page.getByTestId("payment-status")).toContainText("outstanding GHS 0.00");

  // Full payment alone is not enough: the creative gate blocks by default. The e2e app runs with creative storage on (test adapter), so the
  // deprecated manual record is gone and the gate clears only when an advertiser uploads and staff approve a verified creative (B6).
  await expect(page.getByTestId("blockers-SCHEDULED")).not.toContainText("payment not paid");
  await expect(page.getByTestId("gate-creative")).toContainText("0 of 1 booking lines have an approved, verified creative");
  await expect(page.getByRole("button", { name: "Record creative approved (manual)" })).toHaveCount(0);
  await approveCreativeForBooking(page);
  await expect(page.getByTestId("gate-creative")).toContainText("approved, verified creative");

  await page.locator("#s-window").fill("06:00 to 22:00 daily");
  await page.locator("#s-device").fill("SYN-PLAYLIST-1");
  await page.getByRole("button", { name: "Save schedule readiness" }).click();
  await expect(page.getByTestId("schedule-summary")).toContainText("SYN-PLAYLIST-1");
  await expect(page.getByTestId("blockers-SCHEDULED")).toHaveCount(0);
  await page.getByRole("button", { name: "Schedule booking" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Scheduled");

  // An open incident blocks activation until resolved.
  await page.locator("#inc-cause").fill("Synthetic test: screen power fault");
  await page.getByRole("button", { name: "Open incident" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Incident opened");
  await expect(page.getByTestId("blockers-LIVE")).toContainText("open incident");
  await expect(page.getByRole("button", { name: "Confirm activation" })).toHaveCount(0);
  await page.locator("#i-0-resp").fill("Synthetic test: power restored");
  await page.getByRole("button", { name: "Resolve incident" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Incident resolved");

  // Going live is an explicit command with an evidence note.
  await page.getByRole("button", { name: "Confirm activation" }).click();
  await expect(page.getByTestId("booking-error")).toContainText("Review the details");
  await page.locator("#a-note").fill("Synthetic test: seen on site by the founder");
  await page.getByRole("button", { name: "Confirm activation" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Live");
  await expect(page.getByTestId("activation-record")).toContainText("Synthetic test");

  // A new incident on a live booking shows the derived blocked state, and resolving clears it.
  await page.locator("#inc-cause").fill("Synthetic test: second fault");
  await page.getByRole("button", { name: "Open incident" }).click();
  await expect(page.getByTestId("blocked-banner")).toBeVisible();
  await page.goto("/admin/incidents?state=OPEN");
  await expect(page.getByTestId("incident-list")).toContainText("Synthetic test: second fault");
  const mine = page.locator("li", { hasText: "Synthetic test: second fault" });
  await mine.getByLabel("Response taken").fill("Synthetic test: fixed");
  await mine.getByRole("button", { name: "Resolve incident" }).click();
  await expect(page.getByText("Incident resolved.")).toBeVisible();
  await page.goto(bookingUrl);
  await expect(page.getByTestId("blocked-banner")).toHaveCount(0);
  // Completion is blocked: the end date has not passed and there is no report gate.
  await expect(page.getByTestId("blockers-COMPLETED")).toContainText("end date not passed");
  await expect(page.getByTestId("timeline")).toContainText("BOOKING_");
});

test("cancelling a booking releases future dates so another quote can hold them", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  const bookingUrl = await createConfirmedBooking(page, org, id, inDays(40), inDays(47));

  await page.getByRole("button", { name: "Cancel booking" }).click();
  await expect(page.getByTestId("booking-error")).toContainText("Review the details");
  await expect(page.getByTestId("booking-status")).toContainText("Confirmed");
  await page.locator("#cx-reason").fill("Synthetic test: client withdrew");
  await page.getByRole("button", { name: "Cancel booking" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Cancelled");
  await expect(page.getByTestId("cancellation-release")).toContainText("released");
  await expect(page.getByRole("button", { name: "Cancel booking" })).toHaveCount(0);

  // The same dates can be held again.
  await createDraftQuote(page, org, { placement: id, start: inDays(40), end: inDays(47), ...SYNTHETIC_LINE });
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();
  await page.goto(bookingUrl);
  await expect(page.getByTestId("cancellation-record")).toBeVisible();
});

test("a duplicate payment reference and a void invoice are handled with fixed messages", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  await createConfirmedBooking(page, org, id, inDays(50), inDays(53));
  await page.locator("#p-provider").fill("Synthetic Network");
  await page.locator("#p-ref").fill("SYN-DUP-REF-1");
  await page.locator("#p-amount").fill("1000");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Payment recorded");
  await page.locator("#p-provider").fill("Synthetic Network");
  await page.locator("#p-ref").fill("syn-dup-ref-1");
  await page.locator("#p-amount").fill("1000");
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("booking-error")).toContainText("already recorded");
  // A reported payment blocks voiding.
  await page.locator("#void-reason").fill("Synthetic test void");
  await page.getByRole("button", { name: "Void invoice" }).click();
  // Wait for the void response itself: the duplicate payment error is still on screen until the redirect lands.
  await page.waitForURL((url) => url.searchParams.has("error") && url.searchParams.get("error") !== "DUPLICATE_PAYMENT");
  await expect(page.getByTestId("booking-error")).toBeVisible();
  await expect(page.getByTestId("invoice-ISSUED")).toBeVisible();
  await page.getByRole("form", { name: /^Reject payment/ }).first().getByLabel("Reason for rejecting").fill("Synthetic test: not found in statement");
  await page.getByRole("button", { name: "Reject payment" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Payment rejected");
  await page.locator("#void-reason").fill("Synthetic test void");
  await page.getByRole("button", { name: "Void invoice" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Invoice voided");
  await expect(page.getByTestId("invoice-VOID")).toBeVisible();
  await page.locator("#re-reason").fill("Synthetic test reissue");
  await page.getByRole("button", { name: "Reissue invoice" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("new invoice");
  await expect(page.getByTestId("invoice-ISSUED")).toContainText("INV-");
});

test("nav shows Bookings and Incidents and the overview shows real operations counters", async ({ page }) => {
  await page.goto("/admin");
  const nav = page.getByRole("navigation", { name: "Admin" });
  await expect(nav.getByRole("link", { name: "Bookings", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Incidents", exact: true })).toBeVisible();
  await expect(page.getByTestId("operations-counters")).toContainText("Payments awaiting verification");
  await expect(page.getByTestId("operations-counters")).toContainText("Open incidents");
});

test("axe finds no violations on the bookings list, a booking detail page and the incidents page", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  const url = await createConfirmedBooking(page, org, id, inDays(60), inDays(63));
  await recordPayment(page, "1000");
  await page.locator("#inc-cause").fill("Synthetic test: fault for axe");
  await page.getByRole("button", { name: "Open incident" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Incident opened");
  for (const path of ["/admin/bookings", url, "/admin/incidents"]) {
    await page.goto(path);
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations, path).toEqual([]);
  }
});

test("a payment can be recorded from the keyboard alone", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  await createConfirmedBooking(page, org, id, inDays(70), inDays(73));
  await page.locator("#p-method").focus();
  await page.keyboard.press("ArrowUp");
  for (const [name, value] of [["provider", "Synthetic Bank"], ["reference", "SYN-KEY-REF-1"], ["amountPesewas", "2500"]] as const) {
    await page.keyboard.press("Tab");
    await expect(page.locator(`[name="${name}"]`).first()).toBeFocused();
    await page.keyboard.type(value);
  }
  await page.getByRole("button", { name: "Record payment" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("booking-notice")).toContainText("Payment recorded");
  await expect(page.getByTestId("payment-REPORTED")).toContainText("GHS 25.00");
});

test("no horizontal overflow at 320, 360, 768 and 1440", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page);
  const url = await createConfirmedBooking(page, org, id, inDays(80), inDays(83));
  await recordPayment(page, "1000");
  for (const path of ["/admin/bookings", url, "/admin/incidents"]) await expectNoOverflow(page, path);
});

test("an unknown booking id is a plain 404", async ({ page }) => {
  const response = await page.goto("/admin/bookings/00000000-0000-4000-8000-000000000000");
  expect(response?.status()).toBe(404);
});
