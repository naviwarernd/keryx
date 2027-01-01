import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import {
  bookingIdFromUrl,
  createOrganization,
  createSellableScreen,
  dbInfo,
  inDays,
  memberBrowser,
  organizationOfBookingRow,
  PILOT_DB_FILE,
  pool,
  signInStaff,
  takeBookingLive,
  uniq,
} from "./helpers";
import { createConfirmedBooking, memberApi, uploadCreative } from "../catalog/helpers";

// Tenant isolation, viewer write denial and private caching on the pilot app. Two synthetic organizations A and B each have a booking; A's booking is LIVE with
// a published report and an approved creative. Every probe of A's data by a member of B must look exactly like a probe of a record that does not exist.
// Members and staff are seeded sessions (APP_ENV=test helper); real Google sign-in is not exercised.
test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

type Org = { orgId: string; bookingId: string; reference: string };
const A = {} as Org & { assetId: string; reportId: string; reportHref: string; csvHref: string; bookingPath: string };
const B = {} as Org;
let staffCtx: BrowserContext;
let staff: Page;
let memberA: Awaited<ReturnType<typeof memberBrowser>>;
let memberB: Awaited<ReturnType<typeof memberBrowser>>;
let apiB: APIRequestContext;
let apiViewerA: APIRequestContext;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const NIL = "00000000-0000-4000-8000-000000000000";
const normalize = (text: string): string => text.replace(UUID, "<id>").replace(/req_[0-9a-f]+/g, "<req>").replace(/BK-[A-Z0-9]{8}/g, "<ref>");

async function makeBooking(page: Page): Promise<{ org: string; placement: string; url: string; id: string; reference: string }> {
  const org = await createOrganization(page);
  const { id: placement } = await createSellableScreen(page, undefined, PILOT_DB_FILE);
  const url = await createConfirmedBooking(page, org, placement, inDays(0), inDays(10), "SCREEN");
  return { org, placement, url, id: bookingIdFromUrl(url), reference: ((await page.getByTestId("booking-heading").textContent()) ?? "").trim() };
}

test.beforeAll(async ({ browser }: { browser: Browser }) => {
  staffCtx = await browser.newContext({ baseURL: dbInfo(PILOT_DB_FILE).origin });
  await signInStaff(staffCtx, PILOT_DB_FILE);
  staff = await staffCtx.newPage();

  const a = await makeBooking(staff);
  await takeBookingLive(staff, PILOT_DB_FILE);
  A.bookingId = a.id;
  A.reference = a.reference;
  A.bookingPath = new URL(a.url).pathname;
  A.orgId = await organizationOfBookingRow(PILOT_DB_FILE, a.id);
  const draft = staff.getByRole("form", { name: "Create report draft" });
  await draft.getByLabel(/Period starts/).fill(inDays(0));
  await draft.getByLabel(/Period ends/).fill(inDays(10));
  await draft.getByRole("button", { name: "Create report draft" }).click();
  await expect(staff.getByTestId("delivery-notice")).toContainText("Report draft created");
  await staff.getByRole("button", { name: /^Publish revision 1/ }).click();
  await expect(staff.getByTestId("report-status")).toHaveText("Published");

  const b = await makeBooking(staff);
  B.bookingId = b.id;
  B.reference = b.reference;
  B.orgId = await organizationOfBookingRow(PILOT_DB_FILE, b.id);

  memberA = await memberBrowser(browser, PILOT_DB_FILE, A.orgId);
  memberB = await memberBrowser(browser, PILOT_DB_FILE, B.orgId);
  apiB = await memberApi(PILOT_DB_FILE, B.orgId);
  apiViewerA = await memberApi(PILOT_DB_FILE, A.orgId, "ADVERTISER_VIEWER");

  await memberA.page.goto(`/portal/bookings/${A.bookingId}?tab=delivery`);
  A.reportHref = (await memberA.page.getByRole("link", { name: /Download printable summary/ }).getAttribute("href"))!;
  A.csvHref = (await memberA.page.getByRole("link", { name: "Download CSV" }).getAttribute("href"))!;
  A.reportId = /reports\/([0-9a-f-]{36})\//.exec(A.reportHref)![1]!;
  const apiA = await memberApi(PILOT_DB_FILE, A.orgId);
  const listed = (await (await apiA.get(`/api/v1/portal/bookings/${A.bookingId}`)).json()) as { data: Record<string, unknown> };
  expect(listed.data).toBeTruthy();
  const assetRow = await pool(PILOT_DB_FILE).query<{ file_asset_id: string }>("select file_asset_id from creative_version where booking_id = $1", [A.bookingId]);
  A.assetId = assetRow.rows[0]!.file_asset_id;
  await apiA.dispose();
});

test.afterAll(async () => {
  await staffCtx?.close();
  await memberA?.context.close();
  await memberB?.context.close();
  await apiB?.dispose();
  await apiViewerA?.dispose();
});

test("control: the owners can read their own campaign, report, asset and download", async () => {
  expect((await memberA.page.goto(`/portal/bookings/${A.bookingId}`))?.status()).toBe(200);
  expect((await memberA.context.request.get(A.reportHref)).status()).toBe(200);
  expect((await memberA.context.request.get(A.csvHref)).status()).toBe(200);
  expect((await memberA.context.request.get(`/api/v1/portal/assets/${A.assetId}`)).status()).toBe(200);
  expect((await memberB.page.goto(`/portal/bookings/${B.bookingId}`))?.status()).toBe(200);
});

test("a member of organization B gets the same not-found response for A's booking, invoice, asset, report and renewal as for ids that do not exist", async () => {
  const realReport = A.reportHref;
  const fakeReport = realReport.replace(A.bookingId, NIL).replace(A.reportId, NIL);
  const probes: Array<{ name: string; method: "get" | "post"; real: string; fake: string; data?: unknown }> = [
    { name: "booking", method: "get", real: `/api/v1/portal/bookings/${A.bookingId}`, fake: `/api/v1/portal/bookings/${NIL}` },
    { name: "reports", method: "get", real: `/api/v1/portal/bookings/${A.bookingId}/reports`, fake: `/api/v1/portal/bookings/${NIL}/reports` },
    { name: "report download html", method: "get", real: realReport, fake: fakeReport },
    { name: "report download csv", method: "get", real: A.csvHref, fake: A.csvHref.replace(A.bookingId, NIL).replace(A.reportId, NIL) },
    { name: "asset", method: "get", real: `/api/v1/portal/assets/${A.assetId}`, fake: `/api/v1/portal/assets/${NIL}` },
    { name: "upload token", method: "post", real: `/api/v1/portal/bookings/${A.bookingId}/creative/upload-token`, fake: `/api/v1/portal/bookings/${NIL}/creative/upload-token`, data: { mime: "image/png", sizeBytes: 100, rightsAcknowledged: true } },
    { name: "complete", method: "post", real: `/api/v1/portal/bookings/${A.bookingId}/creative/complete`, fake: `/api/v1/portal/bookings/${NIL}/creative/complete`, data: { assetId: A.assetId, rightsAcknowledged: true } },
    { name: "renewal", method: "post", real: `/api/v1/portal/bookings/${A.bookingId}/renewal`, fake: `/api/v1/portal/bookings/${NIL}/renewal`, data: { brief: "Synthetic cross-organization probe", privacyAcknowledged: true } },
  ];
  const leadsBefore = Number((await pool(PILOT_DB_FILE).query<{ n: string }>("select count(*) as n from lead where source = 'portal_renewal'")).rows[0]!.n);
  const assetsBefore = Number((await pool(PILOT_DB_FILE).query<{ n: string }>("select count(*) as n from file_asset")).rows[0]!.n);
  for (const p of probes) {
    const options = () => (p.data === undefined ? {} : { data: p.data, headers: { "idempotency-key": uniq("SYN-IDEM") } });
    const real = await apiB[p.method](p.real, options());
    const fake = await apiB[p.method](p.fake, options());
    expect(real.status(), `${p.name} status`).toBe(404);
    expect(fake.status(), `${p.name} fake status`).toBe(404);
    expect(normalize(await real.text()), `${p.name} body`).toBe(normalize(await fake.text()));
    expect(real.headers()["content-type"], `${p.name} type`).toBe(fake.headers()["content-type"]);
  }
  // Nothing was created by the probes.
  expect(Number((await pool(PILOT_DB_FILE).query<{ n: string }>("select count(*) as n from lead where source = 'portal_renewal'")).rows[0]!.n)).toBe(leadsBefore);
  expect(Number((await pool(PILOT_DB_FILE).query<{ n: string }>("select count(*) as n from file_asset")).rows[0]!.n)).toBe(assetsBefore);

  // The pages: same status and identical visible text, and nothing of A is shown.
  for (const tab of ["", "?tab=invoice", "?tab=creative", "?tab=delivery"]) {
    const denied = await memberB.page.goto(`/portal/bookings/${A.bookingId}${tab}`);
    const deniedText = await memberB.page.locator("main, body").first().innerText();
    const missing = await memberB.page.goto(`/portal/bookings/${NIL}${tab}`);
    const missingText = await memberB.page.locator("main, body").first().innerText();
    expect(denied?.status(), `page ${tab}`).toBe(404);
    expect(missing?.status(), `page ${tab}`).toBe(404);
    expect(normalize(deniedText)).toBe(normalize(missingText));
    expect(deniedText).not.toContain(A.reference);
  }
  // B's own list never mentions A.
  await memberB.page.goto("/portal");
  await expect(memberB.page.getByText(A.reference)).toHaveCount(0);
});

test("a viewer can read but every portal write is denied and changes nothing", async () => {
  const db = pool(PILOT_DB_FILE);
  const count = async (sql: string): Promise<number> => Number((await db.query<{ n: string }>(sql)).rows[0]!.n);
  const assetsBefore = await count("select count(*) as n from file_asset");
  const leadsBefore = await count("select count(*) as n from lead where source = 'portal_renewal'");
  expect((await apiViewerA.get(`/api/v1/portal/bookings/${A.bookingId}`)).status()).toBe(200);
  const token = await apiViewerA.post(`/api/v1/portal/bookings/${A.bookingId}/creative/upload-token`, { data: { mime: "image/png", sizeBytes: 100, rightsAcknowledged: true } });
  expect(token.status()).toBe(403);
  const upload = await uploadCreative(apiViewerA, A.bookingId);
  expect(upload.completeStatus).toBeUndefined();
  expect(upload.tokenStatus).toBe(403);
  const renewal = await apiViewerA.post(`/api/v1/portal/bookings/${A.bookingId}/renewal`, { data: { brief: "Synthetic viewer probe", privacyAcknowledged: true }, headers: { "idempotency-key": uniq("SYN-IDEM") } });
  expect(renewal.status()).toBe(403);
  expect(await count("select count(*) as n from file_asset")).toBe(assetsBefore);
  expect(await count("select count(*) as n from lead where source = 'portal_renewal'")).toBe(leadsBefore);

  // The viewer's pages are read-only.
  const viewer = await memberBrowser(memberA.context.browser()!, PILOT_DB_FILE, A.orgId, "ADVERTISER_VIEWER");
  await viewer.page.goto(`/portal/bookings/${A.bookingId}?tab=creative`);
  await expect(viewer.page.getByTestId("upload-readonly")).toBeVisible();
  await expect(viewer.page.getByLabel(/Creative image/)).toHaveCount(0);
  await viewer.page.goto(`/portal/bookings/${A.bookingId}`);
  await expect(viewer.page.getByTestId("renewal-readonly")).toBeVisible();
  await viewer.context.close();

  // Staff-only admin routes refuse members.
  for (const path of ["/api/v1/admin/bookings", "/api/v1/admin/quotes", "/api/v1/admin/settlements", "/api/v1/admin/delivery/batches"]) {
    expect([401, 403, 404], path).toContain((await apiViewerA.get(path)).status());
  }
});

test("portal and admin responses are private, no-store and noindex, and absent from the sitemap and robots allow-list", async ({ request }) => {
  const staffGet = (path: string) => staff.request.get(path);
  const memberGet = (path: string) => memberA.context.request.get(path);
  const cases: Array<[string, () => Promise<{ headers(): Record<string, string>; status(): number }>]> = [
    ["/admin", () => staffGet("/admin")],
    ["/admin/bookings", () => staffGet("/admin/bookings")],
    ["/admin/quotes", () => staffGet("/admin/quotes")],
    ["/admin/settlements", () => staffGet("/admin/settlements")],
    ["/admin booking detail", () => staffGet(A.bookingPath)],
    ["/api/v1/admin/bookings", () => staffGet("/api/v1/admin/bookings")],
    ["/portal", () => memberGet("/portal")],
    ["/portal booking", () => memberGet(`/portal/bookings/${A.bookingId}`)],
    ["/api/v1/portal/bookings", () => memberGet("/api/v1/portal/bookings")],
    ["/api/v1/portal/assets", () => memberGet(`/api/v1/portal/assets/${A.assetId}`)],
    ["report download", () => memberGet(A.reportHref)],
    ["cross-org 404", () => apiB.get(`/api/v1/portal/bookings/${A.bookingId}`)],
  ];
  for (const [name, get] of cases) {
    const response = await get();
    expect(response.status(), name).toBeLessThan(500);
    expect(response.headers()["cache-control"], name).toBe("private, no-store");
    expect(response.headers()["x-robots-tag"], name).toContain("noindex");
  }
  await memberA.page.goto(`/portal/bookings/${A.bookingId}`);
  await expect(memberA.page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await staff.goto("/admin/bookings");
  await expect(staff.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);

  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).not.toMatch(/\/(portal|admin|api)\b/);
  expect(sitemap).not.toContain(A.bookingId);
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toMatch(/Disallow: \/portal/);
  expect(robots).toMatch(/Disallow: \/admin/);
  expect(robots).not.toMatch(/Allow: \/(portal|admin|api)/);
});
