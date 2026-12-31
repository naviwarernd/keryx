import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  addMembership,
  approveCreativeInUi,
  bookingIdFromUrl,
  CATALOG_DB_FILE,
  createConfirmedBooking,
  createOrganization,
  createSellableWall,
  inDays,
  memberBrowser,
  organizationOfBookingRow,
  recordPayment,
  signInStaff,
  syntheticPng,
  takeBookingLive,
  verifyFirstPayment,
  WIDTHS,
} from "./helpers";

// Release B7 advertiser portal pages against the catalog app (portal flag on, APP_ENV=test, test storage adapter). Members are synthetic users
// with seeded sessions (no Google). Every organization, booking and image is synthetic and lives in a disposable database.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

async function booking(page: Page): Promise<{ url: string; id: string; reference: string; orgId: string }> {
  const org = await createOrganization(page);
  const { id: placement } = await createSellableWall(page);
  const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10));
  const id = bookingIdFromUrl(url);
  const reference = ((await page.getByTestId("booking-heading").textContent()) ?? "").trim();
  return { url, id, reference, orgId: await organizationOfBookingRow(CATALOG_DB_FILE, id) };
}


test("a member sees their campaign, blockers, a derived payment status, and uploads a creative that staff approve", async ({ page, browser }) => {
  const { url, id, reference, orgId } = await booking(page);
  const member = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  const m = member.page;

  await m.goto("/portal");
  await expect(m.getByTestId("campaign-item")).toHaveCount(1);
  await expect(m.getByTestId("campaign-item")).toContainText(reference);
  await expect(m.getByTestId("status-chip")).toHaveText("Awaiting creative");

  await m.getByRole("link", { name: reference }).click();
  await expect(m.getByTestId("campaign-heading")).toHaveText(reference);
  await expect(m.getByTestId("blockers")).toContainText("Creative approval needed");
  await expect(m.getByTestId("blockers")).toContainText("Waiting for payment verification");
  await expect(m.getByTestId("agreed-total")).toContainText("GHS 1,265.00");
  await expect(m.getByTestId("timeline")).toContainText("Booking confirmed");
  // No payment button anywhere, and no self-service payment wording as an action.
  await expect(m.getByRole("button", { name: /pay/i })).toHaveCount(0);

  // Delivery is an honest empty state.
  await m.getByRole("link", { name: "Delivery", exact: true }).click();
  await expect(m.getByTestId("delivery-empty")).toHaveText("Delivery reports will appear here once available.");
  await expect(m.getByText(/\b0 (views|viewers|impressions)\b/i)).toHaveCount(0);

  // Upload: client checks, then IN_REVIEW, then APPROVED after staff approval.
  await m.getByRole("link", { name: "Creative", exact: true }).click();
  await expect(m.getByTestId("no-creative")).toBeVisible();
  await m.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await m.getByLabel(/I confirm I hold the rights/).check();
  await m.getByRole("button", { name: "Upload creative" }).click();
  await expect(m.getByTestId("upload-state")).toContainText("Only JPEG and PNG images are accepted.");
  await m.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng() });
  await m.getByRole("button", { name: "Upload creative" }).click();
  await expect(m.getByTestId("upload-state")).toContainText("in review");
  await expect(m.getByTestId("creative-version")).toContainText("Version 1: In review");

  await approveCreativeInUi(page, reference);
  await m.reload();
  await expect(m.getByTestId("creative-version")).toContainText("Version 1: Approved");
  const img = m.getByRole("img", { name: "Approved creative, version 1" });
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(64);
  await expect(m.getByRole("link", { name: "Download version 1" })).toBeVisible();

  // Invoice: payment status comes from verified payments only.
  await page.goto(url);
  await recordPayment(page, "126500");
  await m.getByRole("link", { name: "Invoice", exact: true }).click();
  await expect(m.getByTestId("payment-label")).toHaveText("Payment pending");
  await expect(m.getByTestId("paid-amount")).toContainText("GHS 0.00");
  await verifyFirstPayment(page);
  await m.reload();
  await expect(m.getByTestId("payment-label")).toHaveText("Paid");
  await expect(m.getByTestId("paid-amount")).toContainText("GHS 1,265.00");
  await expect(m.getByRole("button", { name: /pay/i })).toHaveCount(0);
  expect(id).toBeTruthy();
  await member.context.close();
});

test("a rejected creative shows the reason written for the advertiser", async ({ page, browser }) => {
  const { reference, orgId, id } = await booking(page);
  const member = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  const m = member.page;
  await m.goto(`/portal/bookings/${id}?tab=creative`);
  await m.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng() });
  await m.getByLabel(/I confirm I hold the rights/).check();
  await m.getByRole("button", { name: "Upload creative" }).click();
  await expect(m.getByTestId("creative-version")).toContainText("In review");

  await page.goto("/admin/creatives");
  const item = page.locator("li", { has: page.getByRole("link", { name: reference }) }).first();
  await item.getByLabel(/Reason for rejecting/).fill("Synthetic test: image does not match the booked format");
  await item.getByRole("button", { name: "Reject" }).click();
  await expect(page.getByTestId("creative-notice")).toContainText("Creative rejected");
  await m.reload();
  await expect(m.getByTestId("creative-version")).toContainText("Not approved");
  await expect(m.getByTestId("rejection-reason")).toContainText("Synthetic test: image does not match");
  await member.context.close();
});

test("a viewer sees the campaign read-only, and a foreign organization gets the generic not-found page", async ({ page, browser }) => {
  const { id, orgId } = await booking(page);
  const viewer = await memberBrowser(browser, CATALOG_DB_FILE, orgId, "ADVERTISER_VIEWER");
  await viewer.page.goto(`/portal/bookings/${id}?tab=creative`);
  await expect(viewer.page.getByTestId("upload-readonly")).toBeVisible();
  await expect(viewer.page.getByLabel(/Creative image/)).toHaveCount(0);
  await viewer.context.close();

  const other = await booking(page);
  const foreign = await memberBrowser(browser, CATALOG_DB_FILE, other.orgId);
  const own = await foreign.page.goto(`/portal/bookings/${other.id}`);
  expect(own?.status()).toBe(200);
  const denied = await foreign.page.goto(`/portal/bookings/${id}`);
  const missing = await foreign.page.goto("/portal/bookings/00000000-0000-4000-8000-000000000000");
  expect(denied?.status()).toBe(404);
  expect(missing?.status()).toBe(404);
  await expect(foreign.page.getByRole("heading", { name: "Campaign not found" })).toBeVisible();
  const foreignBody = await foreign.page.locator("main, body").first().innerText();
  await foreign.page.goto(`/portal/bookings/${id}`);
  expect(await foreign.page.locator("main, body").first().innerText()).toBe(foreignBody);
  await expect(foreign.page.getByText(other.reference)).toHaveCount(0);
  await foreign.context.close();
});

test("an anonymous visitor is asked to sign in and a staff session is not a member session", async ({ page, browser }) => {
  const { id } = await booking(page);
  const anon = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const a = await anon.newPage();
  await a.goto("/portal");
  await expect(a.getByRole("heading", { name: "Advertiser portal" })).toBeVisible();
  await expect(a.getByText(/Sign in with the Google account/)).toBeVisible();
  await a.goto(`/portal/bookings/${id}`);
  await expect(a.getByText(/Sign in with the Google account/)).toBeVisible();
  await anon.close();
  // The staff session (the default page here) has no membership.
  await page.goto("/portal");
  await expect(page.getByRole("heading", { name: "No portal access" })).toBeVisible();
});

test("a renewal request from a live campaign creates one lead that staff can see, and a viewer cannot send it", async ({ page, browser }) => {
  const { url, id, orgId } = await booking(page);
  const m = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  await m.page.goto(`/portal/bookings/${id}`);
  await expect(m.page.getByRole("button", { name: "Request a renewal" })).toHaveCount(0);

  await page.goto(url);
  await takeBookingLive(page);

  await m.page.goto(`/portal/bookings/${id}`);
  await expect(m.page.getByTestId("status-chip")).toHaveText("Live");
  await m.page.getByRole("button", { name: "Request a renewal" }).click();
  await expect(m.page.getByText("Confirm the privacy notice to send the request.")).toBeVisible();
  await m.page.getByLabel(/What would you like to run next/).fill("Synthetic test: same wall for another month");
  await m.page.getByLabel(/I have read the/).check();
  await m.page.getByRole("button", { name: "Request a renewal" }).click();
  const done = m.page.getByTestId("renewal-done");
  await expect(done).toContainText("Request received");
  const reference = /reference is ([A-Z0-9-]+)\./.exec((await done.textContent()) ?? "")?.[1] ?? "";
  expect(reference).not.toBe("");

  await page.goto(`/admin/leads?q=${reference}`);
  await expect(page.getByRole("link", { name: reference })).toHaveCount(1);

  const viewer = await memberBrowser(browser, CATALOG_DB_FILE, orgId, "ADVERTISER_VIEWER");
  await viewer.page.goto(`/portal/bookings/${id}`);
  await expect(viewer.page.getByTestId("renewal-readonly")).toBeVisible();
  await expect(viewer.page.getByRole("button", { name: "Request a renewal" })).toHaveCount(0);
  await m.context.close();
  await viewer.context.close();
});

test("a user with two organizations must choose one, and every request is scoped to the choice", async ({ page, browser }) => {
  const a = await booking(page);
  const b = await booking(page);
  const m = await memberBrowser(browser, CATALOG_DB_FILE, a.orgId);
  await addMembership(CATALOG_DB_FILE, m.email, b.orgId);

  await m.page.goto("/portal");
  await expect(m.page.getByRole("heading", { name: "Choose an organization" })).toBeVisible();
  await expect(m.page.getByTestId("campaign-item")).toHaveCount(0);
  await expect(m.page.getByText(a.reference)).toHaveCount(0);
  await m.page.getByRole("list", { name: "Your organizations" }).getByRole("link").first().click();
  await expect(m.page.getByTestId("campaign-item")).toHaveCount(1);
  await expect(m.page.getByTestId("switch-organization")).toBeVisible();
  const shown = (await m.page.getByTestId("campaign-item").textContent()) ?? "";
  expect([a.reference, b.reference].filter((r) => shown.includes(r))).toHaveLength(1);

  await m.page.getByTestId("switch-organization").click();
  await expect(m.page.getByRole("heading", { name: "Choose an organization" })).toBeVisible();

  // A client-supplied organization id that is not one of the user's memberships is denied.
  const foreignOrg = await booking(page);
  const response = await m.page.goto(`/portal?organization=${foreignOrg.orgId}`);
  expect(response?.status()).toBeLessThan(500);
  await expect(m.page.getByRole("heading", { name: "No portal access" })).toBeVisible();
  await expect(m.page.getByText(foreignOrg.reference)).toHaveCount(0);
  const api = await m.page.request.get("/api/v1/portal/bookings");
  expect((await api.json()).data.selectionRequired).toBe(true);
  await m.context.close();
});

test("axe finds no serious or critical violations on /portal and every tab", async ({ page, browser }) => {
  const { id, orgId } = await booking(page);
  const m = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  await m.page.goto(`/portal/bookings/${id}?tab=creative`);
  await m.page.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng() });
  await m.page.getByLabel(/I confirm I hold the rights/).check();
  await m.page.getByRole("button", { name: "Upload creative" }).click();
  await expect(m.page.getByTestId("creative-version")).toBeVisible();
  const paths = ["/portal", `/portal/bookings/${id}`, `/portal/bookings/${id}?tab=creative`, `/portal/bookings/${id}?tab=delivery`, `/portal/bookings/${id}?tab=invoice`, `/portal/bookings/${id}?tab=nope`];
  for (const path of paths) {
    await m.page.goto(path);
    const results = await new AxeBuilder({ page: m.page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations, path).toEqual([]);
  }
  await m.context.close();
});

test("the tabs, the file input and the upload button work from the keyboard alone", async ({ page, browser }) => {
  const { id, orgId } = await booking(page);
  const m = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  await m.page.goto(`/portal/bookings/${id}`);
  const tabs = m.page.getByRole("navigation", { name: "Campaign sections" });
  await tabs.getByRole("link", { name: "Overview" }).focus();
  for (const name of ["Creative", "Delivery", "Invoice"]) {
    await m.page.keyboard.press("Tab");
    await expect(tabs.getByRole("link", { name })).toBeFocused();
  }
  await tabs.getByRole("link", { name: "Creative" }).focus();
  await m.page.keyboard.press("Enter");
  await expect(m.page.getByRole("link", { name: "Creative", exact: true })).toHaveAttribute("aria-current", "page");
  await m.page.getByLabel(/Creative image/).focus();
  await expect(m.page.getByLabel(/Creative image/)).toBeFocused();
  await m.page.getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng() });
  await m.page.keyboard.press("Tab");
  await expect(m.page.getByLabel(/I confirm I hold the rights/)).toBeFocused();
  await m.page.keyboard.press("Space");
  await m.page.keyboard.press("Tab");
  await expect(m.page.getByRole("button", { name: "Upload creative" })).toBeFocused();
  await m.page.keyboard.press("Enter");
  await expect(m.page.getByTestId("creative-version")).toContainText("In review");
  await m.context.close();
});

test("no horizontal overflow at 320, 360, 768 and 1440", async ({ page, browser }) => {
  const { id, orgId } = await booking(page);
  const m = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  for (const path of ["/portal", `/portal/bookings/${id}`, `/portal/bookings/${id}?tab=creative`, `/portal/bookings/${id}?tab=delivery`, `/portal/bookings/${id}?tab=invoice`]) {
    for (const width of WIDTHS) {
      await m.page.setViewportSize({ width, height: 900 });
      await m.page.goto(path);
      const overflow = await m.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
  await m.context.close();
});

test("portal pages are private: noindex, no-store, never in the sitemap", async ({ page, browser, request }) => {
  const { id, orgId } = await booking(page);
  const m = await memberBrowser(browser, CATALOG_DB_FILE, orgId);
  const response = await m.page.goto(`/portal/bookings/${id}`);
  expect(response?.headers()["cache-control"]).toMatch(/no-store|no-cache|private/);
  await expect(m.page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  expect(await (await request.get("/sitemap.xml")).text()).not.toContain("/portal");
  await m.context.close();
});
