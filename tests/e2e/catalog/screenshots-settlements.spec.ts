import { expect, test } from "@playwright/test";
import { statementBooking, statementSite, verifiedPayment } from "../../integration/helpers/settlements";
import { CATALOG_DB_FILE, pool, signInStaff, uniq } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Every site, booking, payment, agreement and payout is a synthetic test fixture in a
// disposable database. The 20% share is an arithmetic test value, not a real or proposed host agreement.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

for (const width of [360, 1440]) {
  test(`settlement screenshots at ${width}`, async ({ page, context }) => {
    await signInStaff(context, CATALOG_DB_FILE);
    await page.setViewportSize({ width, height: 900 });
    const db = pool(CATALOG_DB_FILE);
    const staff = (await db.query<{ id: string }>("select user_id as id from staff where active order by created_at desc limit 1")).rows[0]!.id;
    const site = await statementSite(db);
    const name = uniq("Synthetic fixture site");
    await db.query("update site set internal_name = $2, public_title = $2 where id = $1", [site.siteId, name]);
    const b = await statementBooking(db, { staffId: staff }, [{ placementId: site.screenId, media: 100000, production: 5000, tax: 2500 }, { placementId: site.wallId, format: "WALL", media: 50000 }]);
    await verifiedPayment(db, b.invoiceId, staff, 157500, "2024-03-10T09:00:00Z", `SYNPAY-${uniq("S")}-9876`);

    await page.goto(`/admin/settlements/new?siteId=${site.siteId}&period=2024-03`);
    await page.screenshot({ path: `docs/screenshots/settlements-blocked-${width}.png`, fullPage: true });

    await page.goto(`/admin/settlements/agreements/${site.siteId}`);
    const form = page.getByRole("form", { name: "Record host agreement" });
    await form.getByLabel(/^Host share in basis points/).fill("2000");
    await form.getByLabel("Agreement reference").fill("SYNTHETIC-FIXTURE-AGREEMENT");
    await form.getByLabel("Effective from").fill("2024-01-01");
    await form.getByLabel("Signed on (free text)").fill("synthetic fixture");
    await form.getByLabel("Allocation method").fill("Synthetic: pro rata by line amount");
    await form.getByLabel(/I confirm this agreement is signed/).check();
    await form.getByRole("button", { name: "Record agreement version" }).click();
    await expect(page.getByTestId("agreement-notice")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/settlements-agreement-${width}.png`, fullPage: true });

    await page.goto(`/admin/settlements/new?siteId=${site.siteId}&period=2024-03`);
    await page.getByRole("button", { name: "Create draft statement" }).click();
    await expect(page.getByTestId("settlement-notice")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/settlements-draft-${width}.png`, fullPage: true });

    await page.getByRole("button", { name: "Approve statement" }).click();
    await expect(page.getByTestId("settlement-notice")).toContainText("approved");
    const payout = page.getByRole("form", { name: "Record manual payout" });
    await payout.getByLabel("Bank or mobile money reference").fill("SYNTHETIC-FIXTURE-REF-5521");
    await payout.getByLabel("Paid on").fill("2024-04-05");
    await payout.getByRole("button", { name: "Record manual payout" }).click();
    await expect(page.getByTestId("payout-record")).toBeVisible();
    await page.screenshot({ path: `docs/screenshots/settlements-paid-${width}.png`, fullPage: true });

    await page.goto("/admin/settlements");
    await page.screenshot({ path: `docs/screenshots/settlements-list-${width}.png`, fullPage: true });
  });
}
