import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { Buffer } from "node:buffer";
import { SVG_AS_PNG } from "../../../src/modules/creatives/fixtures";
import {
  bookingIdFromUrl,
  CATALOG_DB_FILE,
  createConfirmedBooking,
  createOrganization,
  createSellableWall,
  expectNoOverflow,
  inDays,
  memberApi,
  organizationOfBookingRow,
  signInStaff,
  syntheticPng,
  uploadAsNewMember,
  uploadCreative,
} from "./helpers";

// Release B6 creative storage against the catalog app (portal flag on, APP_ENV=test, CREATIVE_STORAGE_MODE=test: in-memory private
// store and test scanner, no network). Every organization, booking and image is synthetic and lives in a disposable database.
// The portal side is exercised request-level only: there are no portal pages in B6.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

async function bookingWithUpload(page: Page): Promise<{ url: string; id: string; reference: string; versionId: string }> {
  const org = await createOrganization(page);
  const { id: placement } = await createSellableWall(page);
  const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10));
  const id = bookingIdFromUrl(url);
  const reference = ((await page.getByTestId("booking-heading").textContent()) ?? "").trim();
  const result = await uploadAsNewMember(CATALOG_DB_FILE, id);
  expect(result.completeStatus).toBe(200);
  return { url, id, reference, versionId: result.versionId ?? "" };
}

const itemFor = (page: Page, reference: string) => page.locator("li", { has: page.getByRole("link", { name: reference }) }).first();

test("an advertiser upload reaches the queue, staff approve it, and the booking gate turns green", async ({ page }) => {
  const { url, reference, versionId } = await bookingWithUpload(page);

  await page.goto(url);
  await expect(page.getByTestId("gate-creative")).toContainText("0 of 1 booking lines");
  await expect(page.getByTestId("creative-versions")).toContainText("Version 1: In review");

  await page.goto("/admin/creatives");
  await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Creatives", exact: true })).toBeVisible();
  const item = itemFor(page, reference);
  await expect(item.getByTestId("creative-status")).toHaveText("In review");
  await expect(item.getByTestId("creative-scan")).toContainText("Scan clean");
  await expect(item).toContainText("image/png · 64 x 48 px");
  // The preview is the verified file streamed through the staff download route.
  const img = item.getByRole("img", { name: "Uploaded creative, version 1" });
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(64);

  // The download route sends the verified type, nosniff and no-store.
  const download = await page.request.get(`/api/v1/admin/creatives/${versionId}/download?inline=1`);
  expect(download.status()).toBe(200);
  expect(download.headers()["content-type"]).toBe("image/png");
  expect(download.headers()["x-content-type-options"]).toBe("nosniff");
  expect(download.headers()["cache-control"]).toContain("no-store");

  // Approval needs a clearance reference.
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("creative-error")).toContainText("Review the details");
  await expect(itemFor(page, reference).getByTestId("creative-status")).toHaveText("In review");
  await itemFor(page, reference).getByLabel(/Clearance reference/).fill("NOT_APPLICABLE");
  await itemFor(page, reference).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("creative-notice")).toContainText("Creative approved");
  await expect(itemFor(page, reference).getByTestId("creative-status")).toHaveText("Approved");

  await page.goto(url);
  await expect(page.getByTestId("gate-creative")).toContainText("Every booking line has an approved, verified creative.");
  await expect(page.getByTestId("creative-versions")).toContainText("Version 1: Approved");
});

test("a rejection needs a reason, keeps the gate blocked, and a new version can follow", async ({ page }) => {
  const { url, id, reference } = await bookingWithUpload(page);
  await page.goto("/admin/creatives");
  await itemFor(page, reference).getByRole("button", { name: "Reject" }).click();
  await expect(page.getByTestId("creative-error")).toContainText("Review the details");
  await itemFor(page, reference).getByLabel(/Reason for rejecting/).fill("Synthetic test: image does not match the booked format");
  await itemFor(page, reference).getByRole("button", { name: "Reject" }).click();
  await expect(page.getByTestId("creative-notice")).toContainText("Creative rejected");
  await expect(itemFor(page, reference).getByTestId("creative-status")).toHaveText("Rejected");
  await expect(itemFor(page, reference)).toContainText("Rejected: Synthetic test");

  await page.goto(url);
  await expect(page.getByTestId("gate-creative")).toContainText("0 of 1 booking lines");

  const second = await uploadAsNewMember(CATALOG_DB_FILE, id, syntheticPng(80, 60));
  expect(second.completeStatus).toBe(200);
  await page.goto("/admin/creatives?status=IN_REVIEW");
  await expect(itemFor(page, reference)).toContainText("Version 2");
});

test("viewers, foreign organizations, anonymous callers and unsafe files are refused", async ({ page, playwright }) => {
  const { id, reference } = await bookingWithUpload(page);
  const org = await organizationOfBookingRow(CATALOG_DB_FILE, id);
  const origin = new URL(page.url()).origin;
  const body = { mime: "image/png", sizeBytes: 100, rightsAcknowledged: true };

  const viewer = await memberApi(CATALOG_DB_FILE, org, "ADVERTISER_VIEWER");
  expect((await viewer.post(`/api/v1/portal/bookings/${id}/creative/upload-token`, { data: body })).status()).toBe(403);
  await viewer.dispose();

  // A member of another organization sees the booking as not found, on upload and on download.
  const foreignOrg = await createOrganization(page);
  expect(foreignOrg).toBeTruthy();
  const otherBooking = await (async () => {
    const { id: placement } = await createSellableWall(page);
    return bookingIdFromUrl(await createConfirmedBooking(page, foreignOrg, placement, inDays(20), inDays(30)));
  })();
  const foreign = await memberApi(CATALOG_DB_FILE, await organizationOfBookingRow(CATALOG_DB_FILE, otherBooking));
  expect((await foreign.post(`/api/v1/portal/bookings/${id}/creative/upload-token`, { data: body })).status()).toBe(404);
  await foreign.dispose();

  const anonymous = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { origin } });
  expect((await anonymous.post(`/api/v1/portal/bookings/${id}/creative/upload-token`, { data: body })).status()).toBe(401);
  await anonymous.dispose();

  // A staff session is not a member session: the portal route answers 404.
  expect((await page.request.post(`/api/v1/portal/bookings/${id}/creative/upload-token`, { data: body, headers: { origin } })).status()).toBe(404);

  // Spoofed content: SVG bytes declared as PNG fail inspection and never reach the queue.
  const member = await memberApi(CATALOG_DB_FILE, org);
  const spoofed = await uploadCreative(member, id, Buffer.from(SVG_AS_PNG));
  expect(spoofed.completeStatus).toBeGreaterThanOrEqual(400);
  expect(spoofed.versionId).toBeUndefined();
  // MP4 is refused at the token step.
  const mp4 = await member.post(`/api/v1/portal/bookings/${id}/creative/upload-token`, { data: { ...body, mime: "video/mp4" } });
  expect(mp4.status()).toBe(422);
  // The owner can download a verified file only; a rejected or unknown asset id gives 404 with no bytes.
  const missing = await member.get("/api/v1/portal/assets/00000000-0000-4000-8000-000000000000");
  expect(missing.status()).toBe(404);
  await member.dispose();

  await page.goto("/admin/creatives");
  await expect(page.getByRole("link", { name: reference })).toHaveCount(1);
});

test("axe finds no serious or critical violations on /admin/creatives", async ({ page }) => {
  const { reference } = await bookingWithUpload(page);
  await page.goto("/admin/creatives");
  await expect(itemFor(page, reference)).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations).toEqual([]);
});

test("a creative can be rejected from the keyboard alone", async ({ page }) => {
  const { reference } = await bookingWithUpload(page);
  await page.goto("/admin/creatives");
  const reason = itemFor(page, reference).getByLabel(/Reason for rejecting/);
  await reason.focus();
  await page.keyboard.type("Synthetic keyboard test");
  await page.keyboard.press("Tab");
  await expect(itemFor(page, reference).getByRole("button", { name: "Reject" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("creative-notice")).toContainText("Creative rejected");
});

test("no horizontal overflow at 320, 360, 768 and 1440", async ({ page }) => {
  const { url } = await bookingWithUpload(page);
  for (const path of ["/admin/creatives", url]) await expectNoOverflow(page, path);
});

test("purge reports counts only and removes nothing that has a version", async ({ page }) => {
  const { reference } = await bookingWithUpload(page);
  await page.goto("/admin/creatives");
  await page.getByRole("button", { name: "Purge expired uploads" }).click();
  await expect(page.getByTestId("creative-notice")).toContainText("Purge finished");
  await expect(itemFor(page, reference)).toBeVisible();
});
