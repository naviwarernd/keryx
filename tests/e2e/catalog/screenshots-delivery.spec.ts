import { expect, test } from "@playwright/test";
import { bookingIdFromUrl, CATALOG_DB_FILE, createConfirmedBooking, createOrganization, createSellableScreen, inDays, memberBrowser, organizationOfBookingRow, pool, signInStaff, takeBookingLive, uniq } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Every organization, booking, device, creative and log row is a synthetic test fixture in a
// disposable database (SYN- identifiers, plays invented for the test). None of it is a vendor export, a real client or a real measurement.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`delivery screenshots at ${width}`, async ({ page, context, browser }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    const org = await createOrganization(page, "Synthetic Org");
    const { id: placement } = await createSellableScreen(page, "Fixture D");
    const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10), "SCREEN");
    await takeBookingLive(page);
    const id = bookingIdFromUrl(url);
    const source = uniq("SYN-CMS");
    const device = uniq("SYN-DEV");
    const creative = uniq("SYN-CRE");
    await page.setViewportSize({ width, height: 900 });

    await page.goto("/admin/delivery");
    const deviceForm = page.getByRole("form", { name: "Map a device" });
    await deviceForm.getByLabel("Source system name").fill(source);
    await deviceForm.getByLabel(/Device id in the vendor export/).fill(device);
    await deviceForm.getByLabel("Screen placement").selectOption((await pool(CATALOG_DB_FILE).query<{ id: string }>("select placement_id as id from booking_line where booking_id = $1", [id])).rows[0]!.id);
    await deviceForm.getByRole("button", { name: "Save device mapping" }).click();
    await expect(page.getByTestId("delivery-notice")).toContainText("Device mapping saved.");
    const creativeForm = page.getByRole("form", { name: "Map a creative" });
    await creativeForm.getByLabel("Source system name").fill(source);
    await creativeForm.getByLabel(/Creative or playlist id/).fill(creative);
    await creativeForm.getByLabel("Approved creative version").selectOption((await pool(CATALOG_DB_FILE).query<{ id: string }>("select id from creative_version where booking_id = $1 and status = 'APPROVED'", [id])).rows[0]!.id);
    await creativeForm.getByRole("button", { name: "Save creative mapping" }).click();
    await expect(page.getByTestId("delivery-notice")).toContainText("Creative mapping saved.");

    const decided = (await pool(CATALOG_DB_FILE).query<{ at: Date }>("select decision_at as at from creative_version where booking_id = $1 and status = 'APPROVED'", [id])).rows[0]!.at.getTime();
    const first = Math.ceil(decided / 1000) * 1000 + 1000;
    const wait = first + 12_000 - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";
    const csv = [
      "event_id,device_id,creative_id,started_at,duration_s,result",
      `E1,${device},${creative},${iso(first)},2,completed`,
      `E2,${device},${creative},${iso(first + 3000)},2,completed`,
      `E3,${device},${creative},${iso(first + 6000)},2,completed`,
      `E4,${device},${creative},${iso(first + 9000)},2,skipped`,
      `E5,SYN-NO-SUCH-DEVICE,${creative},${iso(first + 9000)},2,completed`,
    ].join("\n");
    const form = page.getByRole("form", { name: "Import a screen log" });
    await form.getByLabel("Source system name").fill(source);
    await form.getByLabel("Export contents").fill(csv);
    await form.getByLabel("Event id column").fill("event_id");
    await form.getByLabel("Device column").fill("device_id");
    await form.getByLabel("Creative or playlist column").fill("creative_id");
    await form.getByLabel("Start time column").fill("started_at");
    await form.getByLabel(/Duration column/).fill("duration_s");
    await form.getByLabel(/Outcome column/).fill("result");
    await form.getByLabel(/Outcome values that mean completed/).fill("completed");
    await form.getByLabel("Coverage starts").fill(new Date(decided - 60_000).toISOString().slice(0, 16));
    await form.getByLabel("Coverage ends").fill(new Date(Date.now() + 120_000).toISOString().slice(0, 16));
    await form.getByRole("button", { name: /^Dry run/ }).click();
    await expect(page.getByTestId("import-preview")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/delivery-import-preview-${width}.png`, fullPage: true });
    await form.getByRole("button", { name: "Apply import" }).click();
    await expect(page.getByTestId("import-applied")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/delivery-admin-${width}.png`, fullPage: true });

    await page.goto(url);
    const draftForm = page.getByRole("form", { name: "Create report draft" });
    await draftForm.getByLabel(/Period starts/).fill(inDays(0));
    await draftForm.getByLabel(/Period ends/).fill(inDays(10));
    await draftForm.getByLabel(/Actual loop length/).fill("10");
    await draftForm.getByLabel(/Operating window from/).fill(inDays(0));
    await draftForm.getByLabel(/Operating window to/).fill(inDays(10));
    await draftForm.getByLabel("Daily start time (HH:MM)").fill("06:00");
    await draftForm.getByLabel("Daily end time (HH:MM)").fill("22:00");
    await draftForm.getByRole("button", { name: "Create report draft" }).click();
    await expect(page.getByTestId("report-item")).toBeVisible();
    await page.getByTestId("delivery-section").screenshot({ path: `docs/screenshots/delivery-booking-draft-${width}.png` });
    await page.getByRole("button", { name: /^Publish revision 1/ }).click();
    await expect(page.getByTestId("report-status")).toHaveText("Published");

    const m = await memberBrowser(browser, CATALOG_DB_FILE, await organizationOfBookingRow(CATALOG_DB_FILE, id));
    await m.page.setViewportSize({ width, height: 900 });
    await m.page.goto(`/portal/bookings/${id}?tab=delivery`);
    await expect(m.page.getByTestId("delivery-report")).toBeVisible();
    await m.page.screenshot({ path: `docs/screenshots/delivery-portal-${width}.png`, fullPage: true });
    await m.context.close();
  });
}
