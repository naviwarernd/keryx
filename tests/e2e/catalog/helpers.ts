import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, request as playwrightRequest, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";
import { makePng } from "../../../src/modules/creatives/fixtures";

// All data here is synthetic and lives only in a disposable test database. Nothing is shown on the real site.
export const CATALOG_DB_FILE = ".e2e-catalog-db.json";
export const LEADS_DB_FILE = ".e2e-leads-db.json";
export const REQUIREMENTS = ["RIGHTS", "OWNER_AUTHORITY", "MMDA_APPROVAL", "ROAD_CLEARANCE", "SAFETY", "INSURANCE"] as const;
export const WIDTHS = [320, 360, 768, 1440] as const;

type DbInfo = { databaseUrl: string; origin: string; authSecret: string };
export const dbInfo = (file: string): DbInfo => JSON.parse(readFileSync(file, "utf8")) as DbInfo;

const pools = new Map<string, Pool>();
export function pool(file: string): Pool {
  let p = pools.get(file);
  if (!p) {
    p = new Pool({ connectionString: dbInfo(file).databaseUrl, max: 2 });
    pools.set(file, p);
  }
  return p;
}

/** Seeds a synthetic ADMIN and signs the browser context in with the APP_ENV=test session helper. */
export async function signInStaff(context: BrowserContext, file: string): Promise<void> {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "staff"], {
    env: { ...process.env, APP_ENV: "test", E2E_DB_INFO_FILE: file },
    encoding: "utf8",
  });
  const s = JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
  await context.addCookies([{ name: s.name, value: s.value, url: dbInfo(file).origin, httpOnly: true, sameSite: "Lax" }]);
}

export const uniq = (prefix: string): string => `${prefix}-${randomBytes(3).toString("hex")}`;

export type Fixture = { slug: string; siteSlug: string; title: string; siteId: string; url: string };

export async function createSite(page: Page, siteSlug: string, area = "Osu"): Promise<string> {
  await page.goto("/admin/locations/new");
  await page.locator("#site-internalName").fill(`Synthetic site ${siteSlug}`);
  await page.locator("#site-publicTitle").fill(`Synthetic site ${siteSlug}`);
  await page.locator("#site-slug").fill(siteSlug);
  await page.locator("#site-typeContext").fill("building wall");
  await page.locator("#site-area").fill(area);
  await page.locator("#site-city").fill("Accra");
  await page.getByRole("button", { name: "Create site" }).click();
  await expect(page.getByText("Site created as a draft.")).toBeVisible();
  return page.url().split("/admin/locations/")[1]?.split("?")[0] ?? "";
}

export async function verifyReadiness(page: Page, type: (typeof REQUIREMENTS)[number], validUntil = "2099-12-31"): Promise<void> {
  const item = page.locator("li", { has: page.locator(`[data-testid="readiness-${type}"]`) });
  await item.locator("summary").click();
  await item.locator(`#rd-${type}-status`).selectOption("VERIFIED");
  await item.locator(`#rd-${type}-exp`).selectOption("date");
  await item.locator(`#rd-${type}-date`).fill(validUntil);
  await item.locator(`#rd-${type}-ref`).fill("SYN-REF-1");
  await item.getByRole("button", { name: /^Save / }).click();
  // The notice text repeats between saves, so wait for this requirement's own summary to change.
  await expect(page.getByTestId(`readiness-${type}`)).toContainText(`Verified until`);
}

export async function addWall(page: Page, slug: string, title: string, opts: { price?: string; approvePrice?: boolean } = {}): Promise<void> {
  await page.locator("#new-WALL-slug").fill(slug);
  await page.locator("#new-WALL-title").fill(title);
  await page.locator("#new-WALL-photo").fill("placements/e2e-fixture.png");
  await page.locator("#new-WALL-sum").fill("A synthetic wall used only in automated tests.");
  await page.locator("#new-WALL-w").fill("6000");
  await page.locator("#new-WALL-h").fill("3000");
  if (opts.price) await page.locator("#new-WALL-price").fill(opts.price);
  if (opts.approvePrice) await page.locator("#new-WALL-approve").check();
  await page.getByRole("button", { name: "Add wall" }).click();
  await expect(page.getByText("Placement created as a draft.")).toBeVisible();
}

export async function addScreen(page: Page, slug: string, title: string): Promise<void> {
  await page.locator("#new-SCREEN-slug").fill(slug);
  await page.locator("#new-SCREEN-title").fill(title);
  await page.locator("#new-SCREEN-photo").fill("placements/e2e-fixture.png");
  await page.locator("#new-SCREEN-sum").fill("A synthetic screen used only in automated tests.");
  await page.locator("#new-SCREEN-rw").fill("1920");
  await page.locator("#new-SCREEN-rh").fill("1080");
  await page.locator("#new-SCREEN-or").selectOption("LANDSCAPE");
  await page.locator("#new-SCREEN-cap").fill("2");
  await page.locator("#new-SCREEN-hrs").fill("Synthetic hours for tests");
  await page.getByRole("button", { name: "Add screen" }).click();
  await expect(page.getByText("Placement created as a draft.")).toBeVisible();
}

export async function publish(page: Page, title: string): Promise<void> {
  const form = page.getByRole("form", { name: `Publish ${title}` });
  await form.getByLabel("Sign-off reason (required)").fill("Synthetic test sign-off");
  await form.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText(/Placement published/)).toBeVisible();
}

/** Creates a site with all six readiness checks verified, one wall placement, and publishes it. */
export async function createPublished(
  page: Page,
  opts: { area?: string; price?: string; approvePrice?: boolean; label?: string; format?: "WALL" | "SCREEN"; validUntil?: string } = {},
): Promise<Fixture> {
  const siteSlug = uniq("e2e-site");
  const screen = opts.format === "SCREEN";
  const slug = uniq(screen ? "e2e-screen" : "e2e-wall");
  const title = `Synthetic ${screen ? "screen" : "wall"} ${opts.label ?? slug}`;
  const siteId = await createSite(page, siteSlug, opts.area);
  for (const type of REQUIREMENTS) await verifyReadiness(page, type, opts.validUntil);
  if (screen) await addScreen(page, slug, title);
  else await addWall(page, slug, title, opts);
  await publish(page, title);
  return { slug, siteSlug, title, siteId, url: `/locations/${slug}` };
}

/** Simulates time passing: moves every readiness expiry for the site into the past. */
export async function expireReadiness(file: string, siteId: string): Promise<void> {
  const past = new Date(Date.now() - 24 * 3600 * 1000);
  const db = pool(file);
  await db.query("update readiness_record set valid_until = $1 where site_id = $2 and valid_until is not null", [past, siteId]);
  await db.query("update placement set readiness_valid_until = $1 where site_id = $2 and state = 'READY'", [past, siteId]);
}

export async function expectNoOverflow(page: Page, path: string): Promise<void> {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
  }
}

/** The id of a placement, found by its public slug (the e2e database is disposable and synthetic). */
export async function placementId(file: string, slug: string): Promise<string> {
  const result = await pool(file).query<{ id: string }>("select id from placement where public_slug = $1", [slug]);
  const id = result.rows[0]?.id;
  if (!id) throw new Error(`no placement with slug ${slug}`);
  return id;
}

/** A yyyy-mm-dd date `days` from today (UTC, which is Accra local time). */
export const inDays = (days: number): string => new Date(Date.now() + days * 24 * 3600 * 1000).toISOString().slice(0, 10);

/** Seeds an active HELD reservation on a unit with raw SQL, the way the later quote service will. Synthetic rows only. */
export async function seedHold(file: string, unitId: string, start: string, end: string): Promise<void> {
  const db = pool(file);
  const staff = (await db.query<{ user_id: string }>("select user_id from staff limit 1")).rows[0]?.user_id;
  const org = (await db.query<{ id: string }>("insert into organization (display_name) values ($1) returning id", [`Synthetic Org ${uniq("o")}`])).rows[0]?.id;
  const quote = (await db.query<{ id: string }>(
    "insert into quote (organization_id, reference, created_by, subtotal_pesewas, tax_pesewas, total_pesewas) values ($1, $2, $3, 1000, 0, 1000) returning id",
    [org, uniq("Q"), staff],
  )).rows[0]?.id;
  const placement = (await db.query<{ placement_id: string }>("select placement_id from inventory_unit where id = $1", [unitId])).rows[0]?.placement_id;
  const line = (await db.query<{ id: string }>(
    `insert into quote_line (quote_id, placement_id, format, start_date, end_date, quantity, unit_rate_pesewas, media_pesewas, production_pesewas, discount_pesewas, tax_pesewas, amount_pesewas, scope_snapshot)
     values ($1, $2, 'WALL', $3, $4, 1, 1000, 1000, 0, 0, 0, 1000, '{"note":"SYNTHETIC"}') returning id`,
    [quote, placement, start, end],
  )).rows[0]?.id;
  await db.query(
    "insert into reservation (inventory_unit_id, quote_line_id, start_date, end_date, state, hold_expires_at) values ($1, $2, $3, $4, 'HELD', '2099-01-01T00:00:00Z')",
    [unitId, line, start, end],
  );
}

export async function unitId(file: string, placement: string, unitKey: string): Promise<string> {
  const result = await pool(file).query<{ id: string }>("select id from inventory_unit where placement_id = $1 and unit_key = $2", [placement, unitKey]);
  const id = result.rows[0]?.id;
  if (!id) throw new Error(`no unit ${unitKey}`);
  return id;
}

/** Creates an active organization through the admin page. Returns its display name. */
export async function createOrganization(page: Page, prefix = "Synthetic Org"): Promise<string> {
  const name = `${prefix} ${uniq("o")}`;
  await page.goto("/admin/organizations");
  await page.locator("#o-name").fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByText("Organization created.")).toBeVisible();
  return name;
}

/** A published, eligible wall with its single unit created (open ended). Returns the fixture and the placement id. */
export async function createSellableWall(page: Page, label?: string, file: string = CATALOG_DB_FILE): Promise<{ fixture: Fixture; id: string }> {
  const fixture = await createPublished(page, { label });
  const id = await placementId(file, fixture.slug);
  await page.goto(`/admin/inventory/${id}`);
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  return { fixture, id };
}

/** A published, eligible SCREEN with its unit capacity set (open ended). Returns the fixture and the placement id. */
export async function createSellableScreen(page: Page, label?: string, file: string = CATALOG_DB_FILE): Promise<{ fixture: Fixture; id: string }> {
  const fixture = await createPublished(page, { label, format: "SCREEN" });
  const id = await placementId(file, fixture.slug);
  await page.goto(`/admin/inventory/${id}`);
  await page.locator("#cap-paid").fill("2");
  await page.locator("#cap-host").fill("0");
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  return { fixture, id };
}

export type LineEntry = { placement?: string; format?: "WALL" | "SCREEN"; start: string; end: string; quantity?: string; rate: string; media: string; production: string; discount: string; tax: string; scope?: string };

/** Fills line row `i` on a quote form. Every amount is typed: nothing is defaulted. Synthetic numbers only. */
export async function fillLine(page: Page, i: number, line: LineEntry): Promise<void> {
  const f = (name: string) => page.locator(`#line-${i}-${name}`);
  if (line.placement) await f("placement").selectOption(line.placement);
  await f("format").selectOption(line.format ?? "WALL");
  await f("start").fill(line.start);
  await f("end").fill(line.end);
  await f("quantity").fill(line.quantity ?? "1");
  await f("rate").fill(line.rate);
  await f("media").fill(line.media);
  await f("production").fill(line.production);
  await f("discount").fill(line.discount);
  await f("tax").fill(line.tax);
  if (line.scope) await f("scope").fill(line.scope);
}

export const SYNTHETIC_LINE = { rate: "100000", media: "120000", production: "5000", discount: "1000", tax: "2500" } as const;

/** Creates a draft quote for an organization through /admin/quotes/new and returns to the detail page. */
export async function createDraftQuote(page: Page, orgName: string, line: LineEntry, validDays = 30): Promise<string> {
  await page.goto("/admin/quotes/new");
  await page.locator("#q-org").selectOption({ label: orgName });
  await page.locator("#q-valid").fill(`${inDays(validDays)}T12:00`);
  await fillLine(page, 0, line);
  await page.getByRole("button", { name: "Create draft quote" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("Draft quote created.");
  return page.url().split("/admin/quotes/")[1]?.split("?")[0] ?? "";
}

export async function sendQuote(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Send quote" }).click();
  await expect(page.getByTestId("quote-notice")).toContainText("Quote sent.");
}

/**
 * A datetime-local value for "acceptance received" that is not before the quote was sent and not in the future.
 * The input has whole-second precision, so wait a little first to be sure the truncated time is after the send time.
 */
export async function acceptanceNow(page: Page): Promise<string> {
  await page.waitForTimeout(1100);
  return new Date().toISOString().slice(0, 19);
}

/**
 * Creates, sends, holds and confirms a quote for one synthetic wall and returns the booking page path.
 * Everything is typed by the test and synthetic. The quote total is 126500 pesewas (GHS 1,265.00) with SYNTHETIC_LINE.
 */
export async function createConfirmedBooking(page: Page, org: string, placement: string, start: string, end: string, format: "WALL" | "SCREEN" = "WALL"): Promise<string> {
  await createDraftQuote(page, org, { placement, start, end, format, ...SYNTHETIC_LINE });
  await sendQuote(page);
  await page.getByRole("button", { name: "Place hold" }).click();
  await expect(page.getByTestId("hold-list")).toBeVisible();
  await page.locator("#c-terms").fill("SYN-TERMS-1");
  await page.locator("#c-ref").fill(uniq("SYN-ACCEPT"));
  await page.locator("#c-received").fill(await acceptanceNow(page));
  await page.getByRole("button", { name: "Confirm booking" }).click();
  await expect(page.getByTestId("booking-reference")).toBeVisible();
  await page.getByRole("link", { name: "Open the booking and invoice" }).click();
  await expect(page.getByTestId("booking-heading")).toHaveText(/^BK-[A-Z0-9]{8}$/);
  return page.url().split("?")[0] ?? "";
}

/** Records a reported payment through the booking page form. Synthetic reference. */
export async function recordPayment(page: Page, amountPesewas: string): Promise<void> {
  await page.locator("#p-provider").fill("Synthetic Network");
  await page.locator("#p-ref").fill(uniq("SYN-PAY"));
  await page.locator("#p-amount").fill(amountPesewas);
  await page.getByRole("button", { name: "Record payment" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Payment recorded");
}

/** Verifies the first reported payment on the page. */
export async function verifyFirstPayment(page: Page): Promise<void> {
  const form = page.getByRole("form", { name: /^Verify payment/ }).first();
  await form.getByLabel("Cleared-funds evidence reference").fill(uniq("SYN-CLEARED"));
  await form.getByLabel(/I saw these funds as cleared/).check();
  await form.getByRole("button", { name: "Verify payment" }).click();
  await expect(page.getByTestId("booking-notice")).toContainText("Payment verified");
}

// ---------------------------------------------------------------- Release B6 creatives (APP_ENV=test, in-memory test store, no network)

/** The booking id from a booking page URL such as /admin/bookings/<uuid>. */
export const bookingIdFromUrl = (url: string): string => url.split("/admin/bookings/")[1]?.split("?")[0] ?? "";

export async function organizationOfBookingRow(file: string, bookingId: string): Promise<string> {
  const row = (await pool(file).query<{ organization_id: string }>("select organization_id from booking where id = $1", [bookingId])).rows[0];
  if (!row) throw new Error("no booking");
  return row.organization_id;
}

/** Seeds a synthetic advertiser member of an organization and returns an API context that carries its session cookie. */
export async function memberApi(file: string, organizationId: string, role: "ADVERTISER_ADMIN" | "ADVERTISER_VIEWER" = "ADVERTISER_ADMIN"): Promise<APIRequestContext> {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "member", "-", organizationId, role], {
    env: { ...process.env, APP_ENV: "test", E2E_DB_INFO_FILE: file },
    encoding: "utf8",
  });
  const s = JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
  const origin = dbInfo(file).origin;
  return playwrightRequest.newContext({ baseURL: origin, extraHTTPHeaders: { cookie: `${s.name}=${encodeURIComponent(s.value)}`, origin } });
}

/** A valid synthetic PNG generated in code (not a real advertiser file). Different sizes give different hashes. */
export const syntheticPng = (width = 64, height = 48): Buffer => makePng(width, height);

export type UploadResult = { tokenStatus: number; putStatus?: number; completeStatus?: number; versionId?: string; assetId?: string; code?: string };

/** Direct-upload flow as the portal client would do it: token, PUT to the test store with the bearer token, complete. */
export async function uploadCreative(api: APIRequestContext, bookingId: string, bytes: Buffer = syntheticPng(), mime = "image/png"): Promise<UploadResult> {
  const token = await api.post(`/api/v1/portal/bookings/${bookingId}/creative/upload-token`, { data: { mime, sizeBytes: bytes.length, rightsAcknowledged: true } });
  if (token.status() !== 201) return { tokenStatus: token.status() };
  const issued = ((await token.json()) as { data: { assetId: string; storageKey: string; token: string } }).data;
  const put = await api.put(`/api/v1/portal/assets/${issued.assetId}/test-upload?key=${encodeURIComponent(issued.storageKey)}`, {
    headers: { authorization: `Bearer ${issued.token}`, "content-type": mime },
    data: bytes,
  });
  if (put.status() !== 204) return { tokenStatus: 201, putStatus: put.status(), assetId: issued.assetId };
  const done = await api.post(`/api/v1/portal/bookings/${bookingId}/creative/complete`, { data: { assetId: issued.assetId, rightsAcknowledged: true } });
  const body = (await done.json()) as { data?: { id: string }; error?: { code: string } };
  return { tokenStatus: 201, putStatus: 204, completeStatus: done.status(), assetId: issued.assetId, ...(body.data ? { versionId: body.data.id } : {}), ...(body.error ? { code: body.error.code } : {}) };
}

/** Uploads a synthetic PNG as a new advertiser admin of the booking's organization and returns the result. */
export async function uploadAsNewMember(file: string, bookingId: string, bytes?: Buffer): Promise<UploadResult> {
  const api = await memberApi(file, await organizationOfBookingRow(file, bookingId));
  try {
    return await uploadCreative(api, bookingId, bytes);
  } finally {
    await api.dispose();
  }
}

/** Staff approves the first creative in review for a booking through /admin/creatives. */
export async function approveCreativeInUi(page: Page, bookingReference: string): Promise<void> {
  await page.goto("/admin/creatives");
  const item = page.locator("li", { has: page.getByRole("link", { name: bookingReference }) }).filter({ has: page.getByRole("button", { name: "Approve" }) }).first();
  await item.getByLabel(/Clearance reference/).fill("NOT_APPLICABLE");
  await item.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("creative-notice")).toContainText("Creative approved");
}

/** Uploads a synthetic PNG for the booking and approves it, so the B5 creative gate passes with the real module. Page must be on the booking. */
export async function approveCreativeForBooking(page: Page, file: string = CATALOG_DB_FILE): Promise<void> {
  const url = page.url().split("?")[0] ?? "";
  const reference = (await page.getByTestId("booking-heading").textContent()) ?? "";
  const result = await uploadAsNewMember(file, bookingIdFromUrl(url));
  expect(result.completeStatus).toBe(200);
  await approveCreativeInUi(page, reference);
  await page.goto(url);
}

// ---------------------------------------------------------------- Release B7 portal pages

/** Seeds a synthetic member and returns a fresh browser context signed in as that member, plus the seeded email. */
export async function memberBrowser(browser: Browser, file: string, organizationId: string, role: "ADVERTISER_ADMIN" | "ADVERTISER_VIEWER" = "ADVERTISER_ADMIN"): Promise<{ context: BrowserContext; page: Page; email: string }> {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "member", "-", organizationId, role], {
    env: { ...process.env, APP_ENV: "test", E2E_DB_INFO_FILE: file },
    encoding: "utf8",
  });
  const s = JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string; email: string };
  const origin = dbInfo(file).origin;
  const context = await browser.newContext({ baseURL: origin });
  await context.addCookies([{ name: s.name, value: s.value, url: origin, httpOnly: true, sameSite: "Lax" }]);
  return { context, page: await context.newPage(), email: s.email };
}

/** Adds an ACTIVE membership for an existing synthetic user (found by email) in another organization. */
export async function addMembership(file: string, email: string, organizationId: string, role: "ADVERTISER_ADMIN" | "ADVERTISER_VIEWER" = "ADVERTISER_ADMIN"): Promise<void> {
  await pool(file).query(
    `insert into membership (organization_id, user_id, role, status) select $1, id, $3, 'ACTIVE' from "user" where email = $2`,
    [organizationId, email, role],
  );
}

/** Staff drives a confirmed booking (page on the booking) to LIVE through the real admin forms. Synthetic data only. */
export async function takeBookingLive(page: Page, file: string = CATALOG_DB_FILE): Promise<void> {
  await recordPayment(page, "126500");
  await verifyFirstPayment(page);
  await approveCreativeForBooking(page, file);
  await page.locator("#s-window").fill("06:00 to 22:00 daily");
  await page.locator("#s-device").fill("SYN-PLAYLIST-1");
  await page.getByRole("button", { name: "Save schedule readiness" }).click();
  await expect(page.getByTestId("schedule-summary")).toContainText("SYN-PLAYLIST-1");
  await page.getByRole("button", { name: "Schedule booking" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Scheduled");
  await page.locator("#a-note").fill("Synthetic test: seen on site by the founder");
  await page.getByRole("button", { name: "Confirm activation" }).click();
  await expect(page.getByTestId("booking-status")).toContainText("Live");
}
