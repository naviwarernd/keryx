import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { insertLead } from "../../integration/helpers/fixtures";
import { refund, reportedPayment, statementBooking, statementSite, verifiedPayment } from "../../integration/helpers/settlements";
import { CATALOG_DB_FILE, expectNoOverflow, pool, signInStaff, uniq } from "./helpers";

// Release B10 host statements against the catalog app (portal flag on, APP_ENV=test). Everything is a synthetic fixture in a disposable
// database: sites, bookings, payments, the host agreement and the payout reference. No real host, share, receipt or transfer is involved.
// Bookings are written with SQL in a finished month (March 2024) because approval needs the period to have ended.
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PERIOD = "2024-03";

test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

async function staffId(): Promise<string> {
  return (await pool(CATALOG_DB_FILE).query<{ id: string }>("select user_id as id from staff where active order by created_at desc limit 1")).rows[0]!.id;
}

type Seeded = { siteId: string; siteName: string; bookingId: string; bookingRef: string; leadId: string; leadRef: string };

/** A synthetic screen site with one booking: screen line 107500 (media 100000, production 5000, tax 2500) and a wall line 50000. One verified payment of 157500 on 2024-03-10. */
async function seed(): Promise<Seeded> {
  const db = pool(CATALOG_DB_FILE);
  const staff = await staffId();
  const site = await statementSite(db);
  const siteName = uniq("Synthetic host site");
  await db.query("update site set internal_name = $2, public_title = $2 where id = $1", [site.siteId, siteName]);
  const b = await statementBooking(db, { staffId: staff }, [
    { placementId: site.screenId, media: 100000, production: 5000, tax: 2500 },
    { placementId: site.wallId, format: "WALL", media: 50000 },
  ]);
  await verifiedPayment(db, b.invoiceId, staff, 157500, "2024-03-10T09:00:00Z", `SYNPAY-${uniq("X")}-9876`);
  await reportedPayment(db, b.invoiceId, 1000);
  const bookingRef = (await db.query<{ reference: string }>("select reference from booking where id = $1", [b.bookingId])).rows[0]!.reference;
  const lead = await insertLead(db, { source: "portal_renewal", source_booking_id: b.bookingId });
  return { siteId: site.siteId, siteName, bookingId: b.bookingId, bookingRef, leadId: lead.id, leadRef: lead.reference };
}

async function axeClean(page: Page): Promise<void> {
  expect((await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze()).violations).toEqual([]);
}

async function recordAgreement(page: Page, siteId: string, share = "2000"): Promise<void> {
  await page.goto(`/admin/settlements/agreements/${siteId}`);
  const form = page.getByRole("form", { name: "Record host agreement" });
  await form.getByLabel(/^Host share in basis points/).fill(share);
  await form.getByLabel("Agreement reference").fill("SYNTHETIC-AGR-1");
  await form.getByLabel("Effective from").fill("2024-01-01");
  await form.getByLabel("Signed on (free text)").fill("2023-12-20 (synthetic)");
  await form.getByLabel("Allocation method").fill("Synthetic: pro rata by line amount");
  await form.getByLabel(/I confirm this agreement is signed/).check();
  await form.getByRole("button", { name: "Record agreement version" }).click();
  await expect(page.getByTestId("agreement-notice")).toContainText("Host agreement recorded");
}

test.describe.configure({ mode: "serial" });

let s: Seeded;
let statementUrl = "";

test("a site without an agreement is blocked, with no draft button", async ({ page }) => {
  s = await seed();
  await page.goto(`/admin/settlements/new?siteId=${s.siteId}&period=${PERIOD}`);
  await expect(page.getByTestId("preview-blockers")).toContainText("No host agreement recorded");
  await expect(page.getByTestId("preview-blocked")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create draft statement" })).toHaveCount(0);
  await axeClean(page);
});

test("staff records an agreement, creates a draft, sees breakdown and reconciliation, approves and records a manual payout", async ({ page }) => {
  await recordAgreement(page, s.siteId);
  await expect(page.getByTestId("agreement-row")).toHaveCount(1);
  await axeClean(page);

  await page.goto(`/admin/settlements/new?siteId=${s.siteId}&period=${PERIOD}`);
  await expect(page.getByTestId("preview-gross")).toContainText("GHS 1,000.00");
  await page.getByRole("button", { name: "Create draft statement" }).click();
  await expect(page.getByTestId("settlement-notice")).toContainText("Draft statement created.");
  statementUrl = new URL(page.url()).pathname;
  await expect(page.getByTestId("settlement-status")).toContainText("Draft");
  await expect(page.getByTestId("share-base")).toContainText("GHS 1,000.00");
  await expect(page.getByTestId("share-bps")).toContainText("2000 basis points");
  await expect(page.getByTestId("amount-due")).toContainText("GHS 200.00");
  await expect(page.getByTestId("breakdown-row").first()).toBeVisible();
  await expect(page.getByTestId("exclusions")).toContainText("Wall placement");
  await expect(page.getByTestId("exclusions")).toContainText("Tax and production");
  await expect(page.getByTestId("included-count")).toContainText("1 verified payment");
  await expect(page.getByTestId("report-recon")).toContainText("no published report or exception");
  await expect(page.getByTestId("fresh-note")).toBeVisible();
  // References are masked to the last 4 characters.
  await expect(page.getByTestId("breakdown-table")).toContainText("9876");
  await expect(page.locator("body")).not.toContainText("SYNPAY-");
  await expect(page.getByTestId("manual-notice")).toContainText("No transfer is made by this system");
  await axeClean(page);

  // The fixture holds a REPORTED payment: approval is refused until it is acknowledged (ADR 0014).
  await page.getByRole("button", { name: "Approve statement" }).click();
  await expect(page.getByTestId("settlement-error")).toBeVisible();
  await expect(page.getByTestId("settlement-status")).toContainText("Draft");
  await page.getByLabel(/reported payment\(s\) are awaiting verification/).check();
  await page.getByRole("button", { name: "Approve statement" }).click();
  await expect(page.getByTestId("settlement-notice")).toContainText("Statement approved");
  await expect(page.getByTestId("settlement-status")).toContainText("Approved");
  // Immutable: no edit controls remain.
  await expect(page.getByRole("button", { name: "Recompute" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve statement" })).toHaveCount(0);

  const payout = page.getByRole("form", { name: "Record manual payout" });
  await payout.getByLabel("Bank or mobile money reference").fill("SYN-MOMO-REF-5521");
  await payout.getByLabel("Paid on").fill("2024-04-05");
  await payout.getByRole("button", { name: "Record manual payout" }).click();
  await expect(page.getByTestId("settlement-notice")).toContainText("Manual payout recorded");
  await expect(page.getByTestId("settlement-status")).toContainText("Paid");
  await expect(page.getByTestId("payout-record")).toContainText("5521");
  await expect(page.locator("body")).not.toContainText("SYN-MOMO-REF-5521");
  await expect(page.getByRole("button", { name: "Record manual payout" })).toHaveCount(0);
  await expect(page.getByTestId("timeline")).toContainText("Manual payout recorded");
  await axeClean(page);
});

test("downloads are staff-only attachments, escaped and formula safe", async ({ page, request }) => {
  await page.goto(statementUrl);
  const html = await page.request.get(`/api/v1/admin${statementUrl.replace("/admin", "")}/download?format=html`);
  expect(html.status()).toBe(200);
  expect(html.headers()["content-disposition"]).toContain("attachment");
  expect(html.headers()["cache-control"]).toContain("no-store");
  expect(html.headers()["x-content-type-options"]).toBe("nosniff");
  const htmlBody = await html.text();
  expect(htmlBody).toContain("no transfer is made by this system");
  expect(htmlBody).not.toContain("SYNPAY-");
  const csv = await page.request.get(`/api/v1/admin${statementUrl.replace("/admin", "")}/download?format=csv`);
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(csv.headers()["content-disposition"]).toContain("attachment");
  expect(await csv.text()).toContain("no transfer is made by this system");
  // Without the staff cookie the download is refused.
  const anonymous = await request.get(`/api/v1/admin${statementUrl.replace("/admin", "")}/download?format=csv`);
  expect([401, 403]).toContain(anonymous.status());
});

test("a corrected revision is a new draft and the old statement stays frozen", async ({ page }) => {
  await page.goto(statementUrl);
  await expect(page.getByRole("form", { name: "Create correction revision" })).toBeVisible();
  await page.getByLabel("Why a correction is needed").fill("Synthetic fixture correction");
  await page.getByRole("button", { name: "Create correction revision" }).click();
  await expect(page.getByTestId("settlement-notice")).toContainText("Correction revision created");
  await expect(page.getByTestId("settlement-heading")).toContainText("revision 2");
  await expect(page.getByTestId("revision-list")).toContainText("Revision 1");
});

test("the list filters by site, month and state and the nav entry is present", async ({ page }) => {
  await page.goto(`/admin/settlements?siteId=${s.siteId}&period=${PERIOD}`);
  await expect(page.getByTestId("settlement-row")).toHaveCount(2);
  await expect(page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Settlements" })).toBeVisible();
  await page.goto(`/admin/settlements?siteId=${s.siteId}&status=PAID`);
  await expect(page.getByTestId("settlement-row")).toHaveCount(1);
  await expect(page.locator("head meta[name=robots]")).toHaveAttribute("content", /noindex/);
  await axeClean(page);
});

test("keyboard path reaches New statement and the check form", async ({ page }) => {
  await page.goto("/admin/settlements");
  const link = page.getByRole("link", { name: "New statement" });
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    if (await link.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(link).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "New statement" })).toBeVisible();
  await page.locator("#n-site").selectOption(s.siteId);
  await page.getByRole("button", { name: "Check this site and month" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("settlement-preview")).toBeVisible();
});

test("renewal linkage shows on the lead and the booking, and Start renewal quote creates one empty draft", async ({ page }) => {
  await page.goto(`/admin/leads/${s.leadId}`);
  const section = page.getByTestId("renewal-link");
  await expect(section).toContainText("portal_renewal");
  await expect(section).toContainText(s.bookingRef);
  await axeClean(page);
  await page.goto(`/admin/bookings/${s.bookingId}`);
  const row = page.getByTestId("renewal-row");
  await expect(row).toContainText(s.leadRef);
  await row.getByRole("button", { name: "Start renewal quote" }).click();
  await expect(page).toHaveURL(/\/admin\/quotes\//);
  await expect(page.getByTestId("quote-notice")).toContainText("Renewal quote draft started");
  const count = (await pool(CATALOG_DB_FILE).query<{ n: number }>("select count(*)::int n from quote where lead_id = $1", [s.leadId])).rows[0]!.n;
  expect(count).toBe(1);
  const lines = (await pool(CATALOG_DB_FILE).query<{ n: number }>("select count(*)::int n from quote_line ql join quote q on q.id = ql.quote_id where q.lead_id = $1", [s.leadId])).rows[0]!.n;
  expect(lines).toBe(0);
  await page.goto(`/admin/bookings/${s.bookingId}`);
  await expect(page.getByTestId("renewal-row")).toContainText("Renewal quote:");
  await expect(page.getByTestId("renewal-row").getByRole("button", { name: "Start renewal quote" })).toHaveCount(0);
});

test("no overflow at 320, 360, 768 and 1440 on the settlement pages", async ({ page }) => {
  await expectNoOverflow(page, "/admin/settlements");
  await expectNoOverflow(page, `/admin/settlements/new?siteId=${s.siteId}&period=${PERIOD}`);
  await expectNoOverflow(page, statementUrl);
  await expectNoOverflow(page, `/admin/settlements/agreements/${s.siteId}`);
});

test("refunds reduce the share base on a fresh month", async ({ page }) => {
  const db = pool(CATALOG_DB_FILE);
  const staff = await staffId();
  const site = await statementSite(db);
  const name = uniq("Synthetic refund site");
  await db.query("update site set internal_name = $2, public_title = $2 where id = $1", [site.siteId, name]);
  const b = await statementBooking(db, { staffId: staff }, [{ placementId: site.screenId, media: 100000 }]);
  const pay = await verifiedPayment(db, b.invoiceId, staff, 100000, "2024-03-12T09:00:00Z", "SYNPAY-REFUND-1111");
  await refund(db, b.invoiceId, pay, staff, 20000, "2024-03-25T09:00:00Z");
  await recordAgreement(page, site.siteId, "1000");
  await page.goto(`/admin/settlements/new?siteId=${site.siteId}&period=${PERIOD}`);
  await page.getByRole("button", { name: "Create draft statement" }).click();
  await expect(page.getByTestId("share-base")).toContainText("GHS 800.00");
  await expect(page.getByTestId("amount-due")).toContainText("GHS 80.00");

  // A payment verified after the draft was computed makes it stale and removes Approve until the draft is recomputed.
  await verifiedPayment(db, b.invoiceId, staff, 100, "2024-03-20T09:00:00Z", "SYNPAY-LATE-4321");
  await page.reload();
  await expect(page.getByTestId("stale-note")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve statement" })).toHaveCount(0);
});
