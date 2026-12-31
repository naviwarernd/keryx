import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import {
  bookingIdFromUrl,
  CATALOG_DB_FILE,
  createConfirmedBooking,
  createOrganization,
  createSellableScreen,
  createSellableWall,
  expectNoOverflow,
  inDays,
  memberBrowser,
  organizationOfBookingRow,
  pool,
  signInStaff,
  syntheticPng,
  takeBookingLive,
  uniq,
  WIDTHS,
} from "./helpers";

// Release B9 delivery, evidence, import and reports against the catalog app (portal flag on, APP_ENV=test, test storage adapter).
// Everything is synthetic and lives in a disposable database: the organizations, the wall photo (a PNG generated in code) and the
// screen log text. No real vendor export, device or client is involved.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

type Live = { url: string; id: string; reference: string };

async function liveBooking(page: Page, kind: "WALL" | "SCREEN"): Promise<Live> {
  const org = await createOrganization(page);
  const { id: placement } = kind === "WALL" ? await createSellableWall(page) : await createSellableScreen(page);
  const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10), kind);
  await takeBookingLive(page);
  return { url, id: bookingIdFromUrl(url), reference: ((await page.getByTestId("booking-heading").textContent()) ?? "").trim() };
}

async function member(browser: Browser, id: string) {
  return memberBrowser(browser, CATALOG_DB_FILE, await organizationOfBookingRow(CATALOG_DB_FILE, id));
}


/** Imports share a per-staff export rate limit (10 a minute) with every parallel test that signs in as the same staff user: wait it out. */
async function clickWithRetry(page: Page, name: string | RegExp, done: Locator): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.getByRole("button", { name }).click();
    const limited = page.getByTestId("import-error").filter({ hasText: "Too many imports" });
    await expect(done.or(limited)).toBeVisible();
    if (await done.isVisible()) return;
    await page.waitForTimeout(12_000);
  }
  throw new Error("still rate limited");
}

const justBefore = (minutes = 1): string => new Date(Date.now() - minutes * 60_000).toISOString().slice(0, 16);

async function uploadEvidence(page: Page, kind: "Posted" | "Inspection" | "Removed", width = 64): Promise<void> {
  const form = page.getByRole("form", { name: "Record wall evidence" });
  await form.getByLabel("Kind").selectOption({ label: kind });
  await form.getByLabel(/Photo taken at/).fill(justBefore());
  await form.getByLabel(/^Photo \(JPEG or PNG/).setInputFiles({ name: "synthetic-wall.png", mimeType: "image/png", buffer: syntheticPng(width, 48) });
  await form.getByLabel(/I confirm the photo may be kept/).check();
  const count = await page.getByTestId("evidence-item").count();
  await form.getByRole("button", { name: "Record evidence" }).click();
  await expect(page.getByTestId("evidence-item")).toHaveCount(count + 1);
}

async function createDraft(page: Page, fill: (form: Locator) => Promise<void> = async () => {}) {
  const form = page.getByRole("form", { name: "Create report draft" });
  await form.getByLabel(/Period starts/).fill(inDays(0));
  await form.getByLabel(/Period ends/).fill(inDays(10));
  await fill(form);
  await form.getByRole("button", { name: "Create report draft" }).click();
  await expect(page.getByTestId("delivery-notice")).toContainText("Report draft created");
}

test("wall evidence is uploaded, reviewed and immutable; a report is drafted, hidden from members, published, viewed and downloaded", async ({ page, browser }) => {
  const live = await liveBooking(page, "WALL");
  await page.goto(live.url);
  await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Delivery", exact: true })).toBeVisible();
  const section = page.getByTestId("delivery-section");
  await expect(section.getByTestId("evidence-empty")).toBeVisible();

  // Evidence needs the acknowledgement and a photo.
  await section.getByRole("button", { name: "Record evidence" }).click();
  await expect(section.getByTestId("evidence-upload-state")).toContainText("Choose a JPEG or PNG");

  await uploadEvidence(page, "Posted");
  const item = page.getByTestId("evidence-item").first();
  await expect(item.getByTestId("evidence-status")).toHaveText("Pending review");
  const img = item.getByRole("img", { name: /Posted evidence photo/ });
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(64);

  // Reject needs a reason, accept is final.
  await item.getByRole("button", { name: "Reject evidence" }).click();
  await expect(page.getByTestId("delivery-error")).toContainText("Review the details");
  await page.getByTestId("evidence-item").first().getByLabel("Reason for rejecting").fill("Synthetic test: photo is blurred");
  await page.getByTestId("evidence-item").first().getByRole("button", { name: "Reject evidence" }).click();
  await expect(page.getByTestId("delivery-notice")).toContainText("Evidence rejected");
  await expect(page.getByTestId("evidence-item").filter({ hasText: "Rejected: Synthetic test: photo is blurred" })).toHaveCount(1);

  await uploadEvidence(page, "Posted", 80);
  const pending = page.getByTestId("evidence-item").filter({ hasText: "Pending review" });
  await pending.getByRole("button", { name: "Accept evidence" }).click();
  await expect(page.getByTestId("delivery-notice")).toContainText("Evidence accepted");
  await expect(page.getByTestId("evidence-item").filter({ hasText: "Accepted" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Accept evidence" })).toHaveCount(0);

  // A draft exists but members cannot see it.
  await createDraft(page);
  await expect(page.getByTestId("report-status")).toHaveText("Draft");
  await expect(page.getByTestId("report-item")).toContainText("Posted on");
  const m = await member(browser, live.id);
  await m.page.goto(`/portal/bookings/${live.id}?tab=delivery`);
  await expect(m.page.getByTestId("delivery-empty")).toContainText("Delivery reports will appear here once available.");
  await expect(m.page.getByTestId("delivery-report")).toHaveCount(0);
  const listing = await m.context.request.get(`/api/v1/portal/bookings/${live.id}/reports`);
  expect(listing.status()).toBe(200);
  expect(((await listing.json()) as { data: { reports: unknown[] } }).data.reports).toEqual([]);

  // Publish, then the member sees it with its basis and can download both summaries.
  await page.getByRole("button", { name: /^Publish revision 1/ }).click();
  await expect(page.getByTestId("delivery-notice")).toContainText("Report published");
  await expect(page.getByTestId("report-status")).toHaveText("Published");
  await expect(page.getByRole("button", { name: /^Publish revision/ })).toHaveCount(0);

  await m.page.goto(`/portal/bookings/${live.id}?tab=delivery`);
  const report = m.page.getByTestId("delivery-report");
  await expect(report).toHaveCount(1);
  await expect(report).toContainText("Revision 1 (current)");
  await expect(report).toContainText("Posted on");
  await expect(report).toContainText(inDays(0));
  await expect(report).toContainText("Date of the earliest accepted posting photo.");
  await expect(m.page.getByTestId("delivery-empty")).toHaveCount(0);
  await expect(m.page.getByText(/do not measure viewers, impressions, reach or sales/)).toBeVisible();

  const html = await m.context.request.get(await m.page.getByRole("link", { name: /Download printable summary/ }).getAttribute("href") as string);
  expect(html.status()).toBe(200);
  expect(html.headers()["content-disposition"]).toMatch(/^attachment; filename="delivery-report-/);
  expect(html.headers()["cache-control"]).toContain("no-store");
  expect(html.headers()["x-content-type-options"]).toBe("nosniff");
  expect(await html.text()).toContain("Delivery report");
  const csv = await m.context.request.get(await m.page.getByRole("link", { name: "Download CSV" }).getAttribute("href") as string);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(await csv.text()).toContain("Posted on");

  expect((await new AxeBuilder({ page: m.page }).withTags(AXE_TAGS).analyze()).violations).toEqual([]);
  for (const width of WIDTHS) {
    await m.page.setViewportSize({ width, height: 900 });
    await m.page.goto(`/portal/bookings/${live.id}?tab=delivery`);
    expect(await m.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `portal delivery at ${width}px`).toBeLessThanOrEqual(0);
  }
  await m.context.close();
});

test("a synthetic screen log is mapped, dry run, applied once, re-run as duplicates, reported and shown to the member", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const live = await liveBooking(page, "SCREEN");
  const source = uniq("SYN-CMS");
  const device = uniq("SYN-DEV");
  const creative = uniq("SYN-CRE");

  // Mappings are free text identifiers chosen by staff.
  await page.goto("/admin/delivery");
  await expect(page.getByTestId("batches-empty")).toBeVisible();
  const deviceForm = page.getByRole("form", { name: "Map a device" });
  await deviceForm.getByLabel("Source system name").fill(source);
  await deviceForm.getByLabel(/Device id in the vendor export/).fill(device);
  // Other tests add screens too: choose the one this booking uses.
  const placementRow = await pool(CATALOG_DB_FILE).query<{ id: string }>("select placement_id as id from booking_line where booking_id = $1", [live.id]);
  await deviceForm.getByLabel("Screen placement").selectOption(placementRow.rows[0]!.id);
  await deviceForm.getByRole("button", { name: "Save device mapping" }).click();
  await expect(page.getByTestId("delivery-notice")).toContainText("Device mapping saved.");
  await expect(page.getByTestId("device-list")).toContainText(device);

  const creativeForm = page.getByRole("form", { name: "Map a creative" });
  await creativeForm.getByLabel("Source system name").fill(source);
  await creativeForm.getByLabel(/Creative or playlist id/).fill(creative);
  const versionRow = await pool(CATALOG_DB_FILE).query<{ id: string }>("select id from creative_version where booking_id = $1 and status = 'APPROVED'", [live.id]);
  await creativeForm.getByLabel("Approved creative version").selectOption(versionRow.rows[0]!.id);
  await creativeForm.getByRole("button", { name: "Save creative mapping" }).click();
  await expect(page.getByTestId("delivery-notice")).toContainText("Creative mapping saved.");

  // Plays must start after the creative was approved and before now. Times are synthetic.
  const decided = (await pool(CATALOG_DB_FILE).query<{ at: Date }>("select decision_at as at from creative_version where booking_id = $1 and status = 'APPROVED'", [live.id])).rows[0]!.at.getTime();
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
    `E6,${device},SYN-NO-SUCH-CREATIVE,${iso(first + 9000)},2,completed`,
    `E7,${device},${creative},not-a-time,2,completed`,
  ].join("\n");

  const form = page.getByRole("form", { name: "Import a screen log" });
  const fillImport = async () => {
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
  };
  await fillImport();
  await expect(form.getByRole("button", { name: "Apply import" })).toBeDisabled();
  const preview = page.getByTestId("import-preview");
  await clickWithRetry(page, /^Dry run/, preview);
  await expect(preview).toContainText("nothing was stored");
  await expect(page.getByTestId("import-preview-counts")).toContainText("7 rows read: 3 would be stored, 0 duplicates, 4 rejected.");
  const reasons = page.getByTestId("import-reject-reasons");
  for (const code of ["NON_COMPLETED_OUTCOME", "UNKNOWN_DEVICE", "UNKNOWN_CAMPAIGN_OR_CREATIVE", "MALFORMED"]) await expect(reasons).toContainText(code);
  await expect(page.getByTestId("import-reject-rows")).toContainText("row 4 NON_COMPLETED_OUTCOME");
  await expect(page.getByTestId("batches-empty")).toBeVisible(); // a dry run wrote nothing

  // Editing anything clears the preview: apply must match what was previewed.
  await form.getByLabel("Time zone for local times").fill("Etc/UTC");
  await expect(preview).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Apply import" })).toBeDisabled();
  await clickWithRetry(page, /^Dry run/, preview);
  await clickWithRetry(page, "Apply import", page.getByTestId("import-applied"));
  await expect(page.getByTestId("import-applied")).toContainText("Import applied.");
  await expect(page.getByTestId("import-applied")).toContainText("3 events stored");
  await expect(page.getByTestId("batch-row")).toHaveCount(1);
  await expect(page.getByTestId("batch-row")).toContainText(source);

  // The same file again: every row is a duplicate and the identical import is a replay.
  await clickWithRetry(page, /^Dry run/, page.getByTestId("import-preview"));
  await expect(page.getByTestId("import-preview-counts")).toContainText("3 duplicates");
  await clickWithRetry(page, "Apply import", page.getByTestId("import-applied"));
  await expect(page.getByTestId("import-applied")).toContainText("already applied");
  await expect(page.getByTestId("batch-row")).toHaveCount(1);
  const stored = await pool(CATALOG_DB_FILE).query("select 1 from delivery_event e join booking_line l on l.id = e.booking_line_id where l.booking_id = $1", [live.id]);
  expect(stored.rowCount).toBe(3);

  // Report: plays are validated unique completed events; coverage is only what was declared.
  await page.goto(live.url);
  await expect(page.getByTestId("expected-devices")).toContainText(device);
  await createDraft(page, async (f) => {
    await f.getByLabel(/Actual loop length/).fill("10");
    await f.getByLabel(/Operating window from/).fill(inDays(0));
    await f.getByLabel(/Operating window to/).fill(inDays(10));
    await f.getByLabel("Daily start time (HH:MM)").fill("00:00");
    await f.getByLabel("Daily end time (HH:MM)").fill("24:00");
  });
  const draft = page.getByTestId("report-item").first();
  await expect(draft).toContainText("Completed plays (device log)");
  await expect(draft).toContainText("Scheduled plays (plan)");
  // One window of 24 h a day for 10 days at a 10 second loop: floor(864,000 s / 10 s) plays.
  await expect(draft).toContainText("86,400 plays");
  await page.getByRole("button", { name: /^Publish revision 1/ }).click();
  await expect(page.getByTestId("report-status")).toHaveText("Published");

  const m = await member(browser, live.id);
  await m.page.goto(`/portal/bookings/${live.id}?tab=delivery`);
  const completed = m.page.getByTestId("delivery-figure").filter({ hasText: "Completed plays (device log)" });
  await expect(completed).toContainText("3 plays");
  await expect(completed).toContainText("Partial");
  await expect(completed).toContainText("not viewers, impressions or sales");
  await expect(m.page.getByTestId("delivery-figure").filter({ hasText: "Delivery rate" })).toContainText("Unavailable");
  await m.context.close();
});

test("without any log data the report says the delivery count is unavailable, never zero", async ({ page, browser }) => {
  const live = await liveBooking(page, "SCREEN");
  await page.goto(live.url);
  await expect(page.getByTestId("expected-devices")).toContainText("No device is mapped");
  await createDraft(page);
  await page.getByRole("button", { name: /^Publish revision 1/ }).click();
  await expect(page.getByTestId("report-status")).toHaveText("Published");

  const m = await member(browser, live.id);
  await m.page.goto(`/portal/bookings/${live.id}?tab=delivery`);
  const completed = m.page.getByTestId("delivery-figure").filter({ hasText: "Completed plays (device log)" });
  await expect(completed).toContainText("Delivery count unavailable");
  await expect(completed).toContainText("Unavailable");
  await expect(m.page.getByTestId("delivery-figure").filter({ hasText: "Log coverage" })).toContainText("No log data");
  await expect(completed).not.toContainText(/\b0 plays\b/);
  await m.context.close();
});

test("/admin/delivery has no accessibility violations, no overflow, and works from the keyboard", async ({ page }) => {
  await page.goto("/admin/delivery");
  await expect(page.getByRole("heading", { level: 1, name: "Delivery" })).toBeVisible();
  await expect(page.getByTestId("delivery-sample-note")).toContainText("synthetic fixture");
  expect((await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations).toEqual([]);
  await expectNoOverflow(page, "/admin/delivery");

  // Tab order through the first fields, then the dry run button by keyboard (an empty form gives a plain error).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin/delivery");
  await page.locator("#imp-source").focus();
  await page.keyboard.type("SYN-KEYBOARD");
  await page.keyboard.press("Tab");
  await expect(page.locator("#imp-format")).toBeFocused();
  await page.getByRole("button", { name: /^Dry run/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("import-error")).toContainText("Paste the export or choose a file.");
  await expect(page.getByRole("button", { name: "Apply import" })).toBeDisabled();
});

test("only staff with the flag can use the delivery routes: anonymous callers and members are refused", async ({ playwright, page, browser }) => {
  const live = await liveBooking(page, "WALL");
  const origin = new URL(page.url()).origin;
  const anon = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { origin } });
  for (const [method, path] of [["get", "/api/v1/admin/delivery/batches"], ["get", `/api/v1/admin/bookings/${live.id}/delivery`], ["post", "/api/v1/admin/delivery/import"]] as const) {
    const response = await anon[method](path);
    expect([401, 403, 404], path).toContain(response.status());
  }
  expect((await anon.get(`/api/v1/portal/bookings/${live.id}/reports`)).status()).toBeGreaterThanOrEqual(401);
  await anon.dispose();
  const m = await member(browser, live.id);
  const asMember = await m.context.request.get("/api/v1/admin/delivery/batches");
  expect([401, 403, 404]).toContain(asMember.status());
  await m.page.goto("/admin/delivery");
  await expect(m.page.getByRole("heading", { level: 1, name: "Delivery" })).toHaveCount(0);
  await m.context.close();
});
