import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import {
  approveCreativeInUi,
  bookingIdFromUrl,
  clickWithRetry,
  createOrganization,
  createSellableScreen,
  dbInfo,
  idAfter,
  inDays,
  nonStaffBrowser,
  PILOT_DB_FILE,
  pool,
  recordPayment,
  shot,
  simulateTimePassing,
  signInStaff,
  syntheticPng,
  uniq,
  verifyFirstPayment,
} from "./helpers";
import { acceptanceNow, createDraftQuote, sendQuote, SYNTHETIC_LINE } from "../catalog/helpers";

/**
 * The full Release B pilot journey (B11 scope item 1), one serial chain on one disposable database (scripts/e2e-pilot-server.ts):
 *
 *   public lead form -> staff qualifies -> organization + invitation accepted -> eligible screen with capacity -> quote (founder-entered
 *   TEST prices) -> hold -> send -> recorded acceptance -> confirm -> partial payment reported and verified -> blockers visible to staff and
 *   member -> remaining payment -> member PNG upload -> test scanner -> staff approval -> scheduled -> live -> screen log dry run and apply ->
 *   report draft and publish -> member sees and downloads -> completed -> renewal request -> start renewal quote -> host agreement, statement,
 *   approval, manual payout -> downloads.
 *
 * UI versus API: every step below drives the real admin and portal UI (forms and server actions) except (a) the creative upload, whose PUT to the
 * test adapter is made by the portal page's own client code (so it is the real UI path), and (b) the download steps, which fetch the attachment
 * endpoints with the signed-in session because a browser download has no page to assert on. Direct SQL is used only for clearly labelled simulations
 * of time passing (the booking end date and the statement month, which the product correctly refuses to reach early).
 *
 * Sign-in uses the APP_ENV=test session helper. Real Google sign-in is NOT exercised and NOT verified here. Every lead, organization, price,
 * payment reference and log row is a synthetic test fixture. Prices are typed by the test to exercise arithmetic and are not offers.
 */
test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

const S: {
  staffCtx?: BrowserContext;
  staff?: Page;
  memberCtx?: BrowserContext;
  member?: Page;
  leadRef: string;
  leadId: string;
  email: string;
  orgName: string;
  orgPath: string;
  orgId: string;
  placementId: string;
  siteId: string;
  quotePath: string;
  bookingPath: string;
  bookingId: string;
  bookingRef: string;
  renewalRef: string;
  statementPath: string;
} = { leadRef: "", leadId: "", email: "", orgName: "", orgPath: "", orgId: "", placementId: "", siteId: "", quotePath: "", bookingPath: "", bookingId: "", bookingRef: "", renewalRef: "", statementPath: "" };

const staff = (): Page => S.staff!;
const member = (): Page => S.member!;
const origin = (): string => dbInfo(PILOT_DB_FILE).origin;

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  S.staffCtx = await browser.newContext({ baseURL: origin() });
  await signInStaff(S.staffCtx, PILOT_DB_FILE);
  S.staff = await S.staffCtx.newPage();
  await S.staff.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await S.staffCtx?.close();
  await S.memberCtx?.close();
});

test("1. a visitor sends an enquiry through the public form and staff qualify it", async ({ browser }) => {
  S.email = `pilot-${uniq("e")}@example.test`;
  const anon = await browser.newContext({ baseURL: origin() });
  const page = await anon.newPage();
  await page.goto("/request-quote");
  await expect(page.getByRole("button", { name: "Send request" })).toBeEnabled();
  await page.locator("#f-name").fill("Ama Synthetic");
  await page.locator("#f-organization").fill("Synthetic Pilot Customer");
  await page.locator("#f-email").fill(S.email);
  await page.locator("#f-interest").selectOption("SCREEN");
  await page.locator("#f-area").fill("Osu");
  await page.locator("#f-privacyAcknowledged").check();
  await page.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByTestId("lead-reference")).toHaveText(/^[A-Z0-9-]+$/);
  S.leadRef = (await page.getByTestId("lead-reference").innerText()).trim();
  await shot(page, "01-public-enquiry-received");
  await anon.close();

  await staff().goto(`/admin/leads?q=${S.leadRef}`);
  await staff().getByRole("table").getByRole("link", { name: S.leadRef }).click();
  await expect(staff().getByRole("heading", { level: 1, name: "Ama Synthetic" })).toBeVisible();
  S.leadId = (await pool(PILOT_DB_FILE).query<{ id: string }>("select id from lead where reference = $1", [S.leadRef])).rows[0]!.id;
  expect(S.leadId).toMatch(/^[0-9a-f-]{36}$/);
  // The lead state machine has no direct NEW to QUALIFIED move: staff contact first, then qualify.
  await staff().getByLabel("New state").selectOption("CONTACTED");
  await staff().getByRole("button", { name: "Save state" }).click();
  await expect(staff().getByText("Lead updated: New to Contacted")).toBeVisible();
  await staff().getByLabel("New state").selectOption("QUALIFIED");
  await staff().getByRole("button", { name: "Save state" }).click();
  await expect(staff().getByText("Lead updated: Contacted to Qualified")).toBeVisible();
  await shot(staff(), "02-lead-qualified");
});

test("2. staff create the organization and invite a member who accepts", async ({ browser }) => {
  S.orgName = await createOrganization(staff(), "Synthetic Pilot Org");
  await staff().waitForURL(/\/admin\/organizations\/[0-9a-f-]{36}/);
  S.orgPath = new URL(staff().url()).pathname;
  S.orgId = idAfter(S.orgPath, "/admin/organizations");
  expect(S.orgId).toMatch(/^[0-9a-f-]{36}$/);
  await staff().goto(S.orgPath);
  await staff().getByLabel(/Email address/).fill(S.email);
  await staff().getByLabel("Role").selectOption("ADVERTISER_ADMIN");
  await staff().getByRole("button", { name: "Create invitation" }).click();
  const link = await staff().getByTestId("invitation-link").inputValue();
  expect(link).toMatch(/\/portal\/accept#token=[A-Za-z0-9_-]{20,}$/);
  await shot(staff(), "03-invitation-created");

  const invitee = await nonStaffBrowser(browser, S.email);
  S.memberCtx = invitee.context;
  S.member = invitee.page;
  await member().setViewportSize({ width: 1440, height: 900 });
  await member().goto(link);
  await member().getByRole("button", { name: "Accept invitation" }).click();
  await expect(member()).toHaveURL(/\/portal$/);
  await expect(member().getByRole("heading", { level: 1, name: S.orgName })).toBeVisible();
  await expect(member().getByText("Role:")).toContainText("Admin");
  await shot(member(), "04-member-portal-empty");
});

test("3. an eligible screen with capacity units exists, and a quote is created with founder-entered TEST prices", async () => {
  const { id } = await createSellableScreen(staff(), "Pilot fixture", PILOT_DB_FILE);
  S.placementId = id;
  S.siteId = (await pool(PILOT_DB_FILE).query<{ site_id: string }>("select site_id from placement where id = $1", [id])).rows[0]!.site_id;
  await staff().goto(`/admin/inventory/${id}`);
  await shot(staff(), "05-capacity-units");

  // 1000 + 120000 + 5000 - 1000 + 2500 style test numbers: they are typed here, not calculated by the product and not real prices.
  await createDraftQuote(staff(), S.orgName, { placement: id, format: "SCREEN", start: inDays(0), end: inDays(10), ...SYNTHETIC_LINE });
  S.quotePath = new URL(staff().url()).pathname;
  await expect(staff().getByTestId("quote-total")).toHaveText("GHS 1,265.00");
  // The staff link the lead to the quote by id. Nothing is matched automatically.
  await staff().locator("#l-lead").fill(S.leadId);
  await staff().getByRole("button", { name: "Save links" }).click();
  await expect(staff().getByText("open the lead")).toBeVisible();
  await shot(staff(), "06-quote-draft");
});

test("4. hold, send, recorded acceptance and confirmation create the booking and one invoice", async () => {
  await sendQuote(staff());
  await staff().getByRole("button", { name: "Place hold" }).click();
  await expect(staff().getByTestId("hold-list")).toBeVisible();
  await shot(staff(), "07-quote-held");
  await staff().locator("#c-terms").fill("SYN-TERMS-1");
  await staff().locator("#c-ref").fill(uniq("SYN-ACCEPT"));
  await staff().locator("#c-received").fill(await acceptanceNow(staff()));
  await staff().getByRole("button", { name: "Confirm booking" }).click();
  await expect(staff().getByTestId("booking-reference")).toHaveText(/^BK-[A-Z0-9]{8}$/);
  await staff().getByRole("link", { name: "Open the booking and invoice" }).click();
  await expect(staff().getByTestId("booking-heading")).toHaveText(/^BK-[A-Z0-9]{8}$/);
  S.bookingRef = ((await staff().getByTestId("booking-heading").textContent()) ?? "").trim();
  S.bookingPath = new URL(staff().url()).pathname;
  S.bookingId = bookingIdFromUrl(staff().url());
  await expect(staff().getByTestId("invoice-ISSUED")).toContainText("GHS 1,265.00");
  const invoices = await pool(PILOT_DB_FILE).query("select 1 from invoice where booking_id = $1", [S.bookingId]);
  expect(invoices.rowCount).toBe(1);
  await shot(staff(), "08-booking-confirmed");
});

test("5. a partial payment is reported and verified, and both staff and the member see what still blocks scheduling", async () => {
  await recordPayment(staff(), "60000");
  await expect(staff().getByTestId("payment-REPORTED")).toContainText("Reported, not verified");
  await verifyFirstPayment(staff());
  await expect(staff().getByTestId("payment-status")).toContainText("Partly paid");
  await expect(staff().getByTestId("blockers-SCHEDULED")).toContainText("not fully paid");
  await expect(staff().getByTestId("blockers-SCHEDULED")).toContainText("Creative approval is not recorded");
  await expect(staff().getByRole("button", { name: "Schedule booking" })).toHaveCount(0);
  await shot(staff(), "09-booking-partial-payment");

  await member().goto(`/portal/bookings/${S.bookingId}`);
  await expect(member().getByTestId("blockers")).toContainText("Creative approval needed");
  await expect(member().getByTestId("blockers")).toContainText("Waiting for payment verification");
  await expect(member().getByRole("button", { name: /pay/i })).toHaveCount(0);
  await shot(member(), "10-member-blockers");
});

test("6. the remaining payment is verified; the member uploads a PNG; the test scanner quarantines it; staff approve", async () => {
  await staff().goto(S.bookingPath);
  await recordPayment(staff(), "66500");
  await verifyFirstPayment(staff());
  await expect(staff().getByTestId("payment-status")).toContainText("Paid");
  await expect(staff().getByTestId("payment-status")).toContainText("outstanding GHS 0.00");

  await member().goto(`/portal/bookings/${S.bookingId}?tab=creative`);
  await expect(member().getByTestId("no-creative")).toBeVisible();
  await member().getByLabel(/Creative image/).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: syntheticPng() });
  await member().getByLabel(/I confirm I hold the rights/).check();
  await member().getByRole("button", { name: "Upload creative" }).click();
  await expect(member().getByTestId("creative-version")).toContainText("Version 1: In review");
  // The test scanner adapter gave the verdict. No real malware scanner exists or ran.
  const scan = await pool(PILOT_DB_FILE).query<{ scan_status: string }>("select f.scan_status from file_asset f join creative_version v on v.file_asset_id = f.id where v.booking_id = $1", [S.bookingId]);
  expect(scan.rows.map((r) => r.scan_status)).toEqual(["CLEAN"]);
  await shot(member(), "11-member-creative-in-review");

  await approveCreativeInUi(staff(), S.bookingRef);
  await shot(staff(), "12-creative-approved");
  await member().reload();
  await expect(member().getByTestId("creative-version")).toContainText("Version 1: Approved");
});

test("7. the booking is scheduled with schedule details, then activation is confirmed LIVE", async () => {
  await staff().goto(S.bookingPath);
  await expect(staff().getByTestId("gate-creative")).toContainText("approved, verified creative");
  await staff().locator("#s-window").fill("06:00 to 22:00 daily");
  await staff().locator("#s-device").fill("SYN-PLAYLIST-1");
  await staff().getByRole("button", { name: "Save schedule readiness" }).click();
  await expect(staff().getByTestId("schedule-summary")).toContainText("SYN-PLAYLIST-1");
  await staff().getByRole("button", { name: "Schedule booking" }).click();
  await expect(staff().getByTestId("booking-status")).toContainText("Scheduled");
  await shot(staff(), "13-booking-scheduled");
  // Live means a person confirmed the play on site. This is a synthetic note: no real site or hardware is involved.
  await staff().locator("#a-note").fill("Synthetic test fixture: no real site or device");
  await staff().getByRole("button", { name: "Confirm activation" }).click();
  await expect(staff().getByTestId("booking-status")).toContainText("Live");
  await shot(staff(), "14-booking-live");
});

test("8. a synthetic screen log is mapped, dry run, applied once, and a report is drafted and published", async () => {
  const db = pool(PILOT_DB_FILE);
  const source = uniq("SYN-CMS");
  const device = uniq("SYN-DEV");
  const creative = uniq("SYN-CRE");
  await staff().goto("/admin/delivery");
  const deviceForm = staff().getByRole("form", { name: "Map a device" });
  await deviceForm.getByLabel("Source system name").fill(source);
  await deviceForm.getByLabel(/Device id in the vendor export/).fill(device);
  await deviceForm.getByLabel("Screen placement").selectOption(S.placementId);
  await deviceForm.getByRole("button", { name: "Save device mapping" }).click();
  await expect(staff().getByTestId("delivery-notice")).toContainText("Device mapping saved.");
  const creativeForm = staff().getByRole("form", { name: "Map a creative" });
  await creativeForm.getByLabel("Source system name").fill(source);
  await creativeForm.getByLabel(/Creative or playlist id/).fill(creative);
  const version = (await db.query<{ id: string; at: Date }>("select id, decision_at as at from creative_version where booking_id = $1 and status = 'APPROVED'", [S.bookingId])).rows[0]!;
  await creativeForm.getByLabel("Approved creative version").selectOption(version.id);
  await creativeForm.getByRole("button", { name: "Save creative mapping" }).click();
  await expect(staff().getByTestId("delivery-notice")).toContainText("Creative mapping saved.");

  // Plays must start after the creative was approved and before now. Times and rows are invented for the test.
  const decided = version.at.getTime();
  const first = Math.ceil(decided / 1000) * 1000 + 1000;
  const wait = first + 12_000 - Date.now();
  if (wait > 0) await staff().waitForTimeout(wait);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + "Z";
  const csv = [
    "event_id,device_id,creative_id,started_at,duration_s,result",
    `E1,${device},${creative},${iso(first)},2,completed`,
    `E2,${device},${creative},${iso(first + 3000)},2,completed`,
    `E3,${device},${creative},${iso(first + 6000)},2,completed`,
    `E4,${device},${creative},${iso(first + 9000)},2,skipped`,
  ].join("\n");
  const form = staff().getByRole("form", { name: "Import a screen log" });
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
  await expect(form.getByRole("button", { name: "Apply import" })).toBeDisabled();
  await clickWithRetry(staff(), /^Dry run/, staff().getByTestId("import-preview"));
  await expect(staff().getByTestId("import-preview")).toContainText("nothing was stored");
  await expect(staff().getByTestId("import-preview-counts")).toContainText("4 rows read: 3 would be stored, 0 duplicates, 1 rejected.");
  expect((await db.query("select 1 from delivery_event e join booking_line l on l.id = e.booking_line_id where l.booking_id = $1", [S.bookingId])).rowCount).toBe(0);
  await shot(staff(), "15-log-import-dry-run");
  await clickWithRetry(staff(), "Apply import", staff().getByTestId("import-applied"));
  await expect(staff().getByTestId("import-applied")).toContainText("3 events stored");
  expect((await db.query("select 1 from delivery_event e join booking_line l on l.id = e.booking_line_id where l.booking_id = $1", [S.bookingId])).rowCount).toBe(3);
  await shot(staff(), "16-log-import-applied");

  await staff().goto(S.bookingPath);
  const draft = staff().getByRole("form", { name: "Create report draft" });
  await draft.getByLabel(/Period starts/).fill(inDays(0));
  await draft.getByLabel(/Period ends/).fill(inDays(10));
  await draft.getByLabel(/Actual loop length/).fill("10");
  await draft.getByLabel(/Operating window from/).fill(inDays(0));
  await draft.getByLabel(/Operating window to/).fill(inDays(10));
  await draft.getByLabel("Daily start time (HH:MM)").fill("00:00");
  await draft.getByLabel("Daily end time (HH:MM)").fill("24:00");
  await draft.getByRole("button", { name: "Create report draft" }).click();
  await expect(staff().getByTestId("delivery-notice")).toContainText("Report draft created");
  await expect(staff().getByTestId("report-item").first()).toContainText("Completed plays (device log)");
  await shot(staff(), "17-report-draft");
  // A draft is not visible to the member.
  await member().goto(`/portal/bookings/${S.bookingId}?tab=delivery`);
  await expect(member().getByTestId("delivery-report")).toHaveCount(0);
  await staff().getByRole("button", { name: /^Publish revision 1/ }).click();
  await expect(staff().getByTestId("report-status")).toHaveText("Published");
});

test("9. the member sees the published report, downloads it, and the booking is completed", async () => {
  await member().goto(`/portal/bookings/${S.bookingId}?tab=delivery`);
  const completed = member().getByTestId("delivery-figure").filter({ hasText: "Completed plays (device log)" });
  await expect(completed).toContainText("3 plays");
  await expect(completed).toContainText("not viewers, impressions or sales");
  await shot(member(), "18-member-report");
  const html = await member().context().request.get((await member().getByRole("link", { name: /Download printable summary/ }).getAttribute("href"))!);
  expect(html.status()).toBe(200);
  expect(html.headers()["content-disposition"]).toMatch(/^attachment; filename="delivery-report-/);
  expect(html.headers()["cache-control"]).toContain("no-store");
  expect(html.headers()["x-content-type-options"]).toBe("nosniff");
  const csv = await member().context().request.get((await member().getByRole("link", { name: "Download CSV" }).getAttribute("href"))!);
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");

  await staff().goto(S.bookingPath);
  await expect(staff().getByTestId("blockers-COMPLETED")).toContainText("has not reached its end date");
  // SIMULATION of time passing (see simulateTimePassing): the end date is exclusive and cannot be reached early. The synthetic contract and its
  // published report period are moved 11 days into the past together, so the report still covers the whole contract and the end date has passed.
  await simulateTimePassing("update booking set start_date = start_date - 11, end_date = end_date - 11 where id = $1", [S.bookingId]);
  await simulateTimePassing("update report set period_start = period_start - 11, period_end = period_end - 11 where booking_id = $1", [S.bookingId]);
  await staff().reload();
  await expect(staff().getByTestId("blockers-COMPLETED")).toHaveCount(0);
  await staff().getByRole("button", { name: "Complete booking" }).click();
  await expect(staff().getByTestId("booking-status")).toContainText("Completed");
  await shot(staff(), "19-booking-completed");
});

test("10. the member requests a renewal and staff start a renewal quote", async () => {
  await member().goto(`/portal/bookings/${S.bookingId}`);
  await expect(member().getByTestId("status-chip")).toHaveText("Completed");
  await member().getByRole("button", { name: "Request a renewal" }).click();
  await member().getByLabel(/What would you like to run next/).fill("Synthetic test fixture: same screen for another month");
  await member().getByLabel(/I have read the/).check();
  await member().getByRole("button", { name: "Request a renewal" }).click();
  const done = member().getByTestId("renewal-done");
  await expect(done).toContainText("Request received");
  S.renewalRef = /reference is ([A-Z0-9-]+)\./.exec((await done.textContent()) ?? "")?.[1] ?? "";
  expect(S.renewalRef).not.toBe("");
  await shot(member(), "20-member-renewal-requested");

  await staff().goto(`/admin/leads?q=${S.renewalRef}`);
  await staff().getByRole("table").getByRole("link", { name: S.renewalRef }).click();
  await expect(staff().getByTestId("renewal-link")).toContainText("None started");
  await staff().getByRole("button", { name: "Start renewal quote" }).click();
  await expect(staff().getByTestId("quote-status")).toContainText("Draft");
  // No price, rate or date is copied from the old booking.
  await expect(staff().getByTestId("quote-total")).toHaveText("GHS 0.00");
  await shot(staff(), "21-renewal-quote-started");
});

test("11. a host agreement is recorded, the statement is drafted, approved and marked paid manually, and the downloads are staff-only", async ({ playwright }) => {
  // SIMULATION of time passing: statements can be approved only after their month has ended, so the synthetic verified payments are dated in a finished month.
  const period = "2024-03";
  await simulateTimePassing("update payment_record set verified_at = '2024-03-10T09:00:00Z' where invoice_id in (select id from invoice where booking_id = $1) and state = 'VERIFIED'", [S.bookingId]);
  await staff().goto(`/admin/settlements/agreements/${S.siteId}`);
  const agreement = staff().getByRole("form", { name: "Record host agreement" });
  // 20% is an arithmetic test value, not a real or proposed host agreement.
  await agreement.getByLabel(/^Host share in basis points/).fill("2000");
  await agreement.getByLabel("Agreement reference").fill("SYNTHETIC-FIXTURE-AGREEMENT");
  await agreement.getByLabel("Effective from").fill("2024-01-01");
  await agreement.getByLabel("Signed on (free text)").fill("synthetic fixture");
  await agreement.getByLabel("Allocation method").fill("Synthetic: pro rata by line amount");
  await agreement.getByLabel(/I confirm this agreement is signed/).check();
  await agreement.getByRole("button", { name: "Record agreement version" }).click();
  await expect(staff().getByTestId("agreement-notice")).toContainText("Host agreement recorded");

  await staff().goto(`/admin/settlements/new?siteId=${S.siteId}&period=${period}`);
  await staff().getByRole("button", { name: "Create draft statement" }).click();
  await expect(staff().getByTestId("settlement-notice")).toContainText("Draft statement created.");
  S.statementPath = new URL(staff().url()).pathname;
  // The base excludes tax and production, so it is below the GHS 1,265.00 paid. The due amount must be exactly the 20% test share of the base.
  await expect(staff().getByTestId("exclusions")).toContainText("Tax and production");
  const money = async (id: string): Promise<number> => Math.round(Number(((await staff().getByTestId(id).innerText()).match(/GHS\s*([\d,]+\.\d\d)/)?.[1] ?? "NaN").replace(/,/g, "")) * 100);
  const base = await money("share-base");
  expect(base).toBeGreaterThan(0);
  expect(base).toBeLessThan(126500);
  expect(Math.abs((await money("amount-due")) - Math.round(base * 0.2))).toBeLessThanOrEqual(1);
  await expect(staff().getByTestId("manual-notice")).toContainText("No transfer is made by this system");
  await shot(staff(), "22-statement-draft");
  await staff().getByRole("button", { name: "Approve statement" }).click();
  await expect(staff().getByTestId("settlement-notice")).toContainText("Statement approved");
  const payout = staff().getByRole("form", { name: "Record manual payout" });
  await payout.getByLabel("Bank or mobile money reference").fill("SYN-MOMO-REF-5521");
  await payout.getByLabel("Paid on").fill("2024-04-05");
  await payout.getByRole("button", { name: "Record manual payout" }).click();
  await expect(staff().getByTestId("settlement-status")).toContainText("Paid");
  await expect(staff().locator("body")).not.toContainText("SYN-MOMO-REF-5521");
  await shot(staff(), "23-statement-paid-manually");

  const download = `/api/v1/admin${S.statementPath.replace("/admin", "")}/download`;
  for (const [format, type] of [["html", "text/html"], ["csv", "text/csv"]] as const) {
    const response = await staff().request.get(`${download}?format=${format}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain(type);
    expect(response.headers()["content-disposition"]).toContain("attachment");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["x-content-type-options"]).toBe("nosniff");
    expect(await response.text()).not.toContain("SYN-MOMO-REF-5521");
  }
  const anon = await playwright.request.newContext({ baseURL: origin() });
  expect([401, 403]).toContain((await anon.get(`${download}?format=csv`)).status());
  // The member of the advertiser organization cannot read a host statement.
  expect([401, 403, 404]).toContain((await member().context().request.get(`${download}?format=csv`)).status());
  await anon.dispose();

  // Evidence the journey left in the audit trail, with no secrets in it.
  const audit = await pool(PILOT_DB_FILE).query<{ action: string }>("select action from audit_event where metadata::text like $1", [`%${S.bookingId}%`]);
  expect(audit.rowCount).toBeGreaterThan(5);
});
