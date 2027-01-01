import { expect, test, type Page } from "@playwright/test";
import {
  approveCreativeInUi,
  bookingIdFromUrl,
  createOrganization,
  createSellableWall,
  expireReadiness,
  inDays,
  memberBrowser,
  organizationOfBookingRow,
  PILOT_DB_FILE,
  pool,
  recordPayment,
  signInStaff,
  simulateTimePassing,
  syntheticPng,
  verifyFirstPayment,
} from "./helpers";
import { acceptanceNow, approveCreativeForBooking, createConfirmedBooking, createDraftQuote, sendQuote, SYNTHETIC_LINE } from "../catalog/helpers";

// Negative-path journeys of the B11 pilot suite (brief section 1), each on its own synthetic organization and placement in the disposable pilot database.
// The UI is driven where a UI exists. Sign-in is the APP_ENV=test session helper: real Google sign-in is not exercised and not verified here.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, PILOT_DB_FILE);
});

/** Confirmed booking on a fresh wall, fully paid, creative approved and schedule readiness saved. The page is left on the booking. */
async function readyToSchedule(page: Page): Promise<{ url: string; id: string; reference: string; siteId: string; orgId: string }> {
  const org = await createOrganization(page);
  const { id: placement, fixture } = await createSellableWall(page, undefined, PILOT_DB_FILE);
  const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10));
  const id = bookingIdFromUrl(url);
  await recordPayment(page, "126500");
  await verifyFirstPayment(page);
  await approveCreativeForBooking(page, PILOT_DB_FILE);
  await page.locator("#s-window").fill("06:00 to 22:00 daily");
  await page.locator("#s-device").fill("SYN-PLAYLIST-1");
  await page.getByRole("button", { name: "Save schedule readiness" }).click();
  await expect(page.getByTestId("schedule-summary")).toContainText("SYN-PLAYLIST-1");
  return { url, id, reference: ((await page.getByTestId("booking-heading").textContent()) ?? "").trim(), siteId: fixture.siteId, orgId: await organizationOfBookingRow(PILOT_DB_FILE, id) };
}

test("a second competing quote cannot hold the same wall dates and nothing is silently double booked", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page, undefined, PILOT_DB_FILE);
  const wall = { placement: id, start: inDays(60), end: inDays(67), ...SYNTHETIC_LINE };
  await createDraftQuote(page, org, wall);
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();

  await createDraftQuote(page, org, { ...wall, start: inDays(63), end: inDays(70) });
  const competing = page.url().split("?")[0] ?? "";
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("quote-error")).toContainText("Not available");
  await expect(page.getByTestId("no-hold")).toBeVisible();
  await page.goto(competing);
  await expect(page.getByRole("button", { name: "Confirm booking" })).toBeVisible();
  const active = await pool(PILOT_DB_FILE).query("select 1 from reservation r join quote_line l on l.id = r.quote_line_id where l.placement_id = $1 and r.state in ('HELD', 'COMMITTED')", [id]);
  expect(active.rowCount).toBe(1);
});

test("an expired hold is released by the expiry action and the quote can no longer be confirmed", async ({ page }) => {
  const org = await createOrganization(page);
  const { id } = await createSellableWall(page, undefined, PILOT_DB_FILE);
  await createDraftQuote(page, org, { placement: id, start: inDays(70), end: inDays(74), ...SYNTHETIC_LINE });
  const quoteId = (page.url().split("/admin/quotes/")[1] ?? "").split("?")[0]!;
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();

  // SIMULATION of time passing: the hold window is moved into the past on the synthetic reservation (the hold clock is not fakeable in a running app).
  await simulateTimePassing("update reservation set hold_expires_at = now() - interval '1 hour' where quote_line_id in (select id from quote_line where quote_id = $1)", [quoteId]);
  await page.goto("/admin/quotes");
  await page.getByRole("button", { name: "Expire due holds" }).click();
  await expect(page.getByTestId("expire-result")).toContainText("quotes expired");
  await page.goto(`/admin/quotes/${quoteId}`);
  await expect(page.getByTestId("no-hold")).toBeVisible();
  // The form may still be offered for a sent quote, but the server refuses: no hold, so nothing can be committed.
  await page.locator("#c-terms").fill("SYN-TERMS-1");
  await page.locator("#c-ref").fill("SYN-ACCEPT-EXPIRED");
  await page.locator("#c-received").fill(await acceptanceNow(page));
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByTestId("quote-error")).toBeVisible();
  await expect(page.getByTestId("booking-reference")).toHaveCount(0);
  expect((await pool(PILOT_DB_FILE).query("select 1 from booking where quote_id = $1", [quoteId])).rowCount).toBe(0);
  const states = await pool(PILOT_DB_FILE).query<{ state: string }>("select r.state from reservation r join quote_line l on l.id = r.quote_line_id where l.quote_id = $1", [quoteId]);
  expect(states.rows.map((r) => r.state)).not.toContain("HELD");
  expect(states.rows.map((r) => r.state)).not.toContain("COMMITTED");
  // The same dates are free again for another quote.
  await createDraftQuote(page, org, { placement: id, start: inDays(70), end: inDays(74), ...SYNTHETIC_LINE });
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();
});

test("an expired site approval blocks scheduling until the approval is valid again", async ({ page }) => {
  const b = await readyToSchedule(page);
  await expect(page.getByTestId("blockers-SCHEDULED")).toHaveCount(0);
  // SIMULATION of time passing: every readiness expiry of the synthetic site moves into the past.
  await expireReadiness(PILOT_DB_FILE, b.siteId);
  await page.reload();
  await expect(page.getByTestId("blockers-SCHEDULED")).toContainText("no longer eligible");
  await expect(page.getByRole("button", { name: "Schedule booking" })).toHaveCount(0);
  await expect(page.getByTestId("booking-status")).toContainText("Confirmed");
});

test("an open incident blocks activation and resolving it unblocks it", async ({ page }) => {
  const b = await readyToSchedule(page);
  await page.getByRole("button", { name: "Schedule booking" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Scheduled");
  await page.locator("#inc-cause").fill("Synthetic test: power fault on the fixture screen");
  await page.getByRole("button", { name: "Open incident" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Incident opened");
  await expect(page.getByTestId("blockers-LIVE")).toContainText("open incident");
  await expect(page.getByRole("button", { name: "Confirm activation" })).toHaveCount(0);
  await page.locator("#i-0-resp").fill("Synthetic test: power restored");
  await page.getByRole("button", { name: "Resolve incident" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Incident resolved");
  await expect(page.getByTestId("blockers-LIVE")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirm activation" })).toBeVisible();
  expect(b.id).toBeTruthy();
});

test("a payment reversed after scheduling blocks activation", async ({ page }) => {
  await readyToSchedule(page);
  await page.getByRole("button", { name: "Schedule booking" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Scheduled");
  await expect(page.getByTestId("blockers-LIVE")).toHaveCount(0);
  const reverse = page.getByRole("form", { name: /^Reverse payment/ }).first();
  await reverse.getByLabel("Reason for reversing").fill("Synthetic test: bank reversed the transfer");
  await reverse.getByRole("button", { name: "Reverse payment" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Payment reversed");
  await expect(page.getByTestId("blockers-LIVE")).toContainText("not fully paid");
  await expect(page.getByRole("button", { name: "Confirm activation" })).toHaveCount(0);
  await expect(page.getByTestId("booking-status")).toContainText("Scheduled");
});

test("a rejected creative shows the reason, the member resubmits a new version and staff approve it", async ({ page, browser }) => {
  const org = await createOrganization(page);
  const { id: placement } = await createSellableWall(page, undefined, PILOT_DB_FILE);
  const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10));
  const id = bookingIdFromUrl(url);
  const reference = ((await page.getByTestId("booking-heading").textContent()) ?? "").trim();
  const m = await memberBrowser(browser, PILOT_DB_FILE, await organizationOfBookingRow(PILOT_DB_FILE, id));
  const upload = async (width: number) => {
    await m.page.goto(`/portal/bookings/${id}?tab=creative`);
    await m.page.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng(width, 48) });
    await m.page.getByLabel(/I confirm I hold the rights/).check();
    await m.page.getByRole("button", { name: "Upload creative" }).click();
  };
  await upload(64);
  await expect(m.page.getByTestId("creative-version")).toContainText("Version 1: In review");

  await page.goto("/admin/creatives");
  const item = page.locator("li", { has: page.getByRole("link", { name: reference }) }).first();
  await item.getByLabel(/Reason for rejecting/).fill("Synthetic test: image does not match the booked format");
  await item.getByRole("button", { name: "Reject" }).click();
  await expect(page.getByTestId("creative-notice")).toContainText("Creative rejected");
  await m.page.reload();
  await expect(m.page.getByTestId("creative-version").first()).toContainText("Not approved");
  await expect(m.page.getByTestId("rejection-reason")).toContainText("Synthetic test: image does not match");

  await upload(80);
  await expect(m.page.getByTestId("creative-version").filter({ hasText: "Version 2" })).toContainText("In review");
  await approveCreativeInUi(page, reference);
  await m.page.reload();
  await expect(m.page.getByTestId("creative-version").filter({ hasText: "Version 2" })).toContainText("Approved");
  const versions = await pool(PILOT_DB_FILE).query<{ status: string }>("select status from creative_version where booking_id = $1 order by version_no", [id]);
  expect(versions.rows.map((r) => r.status)).toEqual(["REJECTED", "APPROVED"]);
  await m.context.close();
});
