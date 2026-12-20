import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { addWall, CATALOG_DB_FILE, createPublished, createSite, expectNoOverflow, expireReadiness, signInStaff, uniq, verifyReadiness, REQUIREMENTS } from "./helpers";

// Synthetic fixtures in a disposable database. Specs use unique slugs because they share one database.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

test("admin creates a site, placement and readiness, publishes, and it appears on /locations", async ({ page }) => {
  const f = await createPublished(page, { area: "Cantonments", price: "1250.00", approvePrice: true });

  await page.goto("/locations");
  const card = page.getByTestId("locations-list").locator("li", { hasText: f.title });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Cantonments, Accra");
  await expect(page.getByTestId("locations-empty")).toHaveCount(0);

  // Filters narrow the list.
  await page.goto("/locations?area=Cantonments&format=wall");
  await expect(page.getByText(f.title)).toBeVisible();
  await page.goto("/locations?format=screen");
  await expect(page.getByText(f.title)).toHaveCount(0);
  await expect(page.getByTestId("locations-no-match")).toBeVisible();

  // Detail: specs, no price while the Settings switch is off.
  await page.goto(f.url);
  await expect(page.locator("h1")).toHaveText(f.title);
  await expect(page.getByText("6000 mm wide by 3000 mm high")).toBeVisible();
  await expect(page.getByTestId("indicative-price")).toHaveCount(0);
  await expect(page.locator(`img[alt^="${f.title}"]`)).toHaveAttribute("src", /e2e-fixture\.png$/);
});

test("unpublishing makes the detail page 404 and removes it from the list", async ({ page }) => {
  const f = await createPublished(page);
  expect((await page.request.get(f.url)).status()).toBe(200);

  await page.goto(`/admin/locations/${f.siteId}`);
  const form = page.getByRole("form", { name: `Remove ${f.title} from public pages` });
  await form.getByLabel("Reason (required)").fill("Synthetic test removal");
  await form.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText("Placement unpublished and returned to draft.")).toBeVisible();

  const response = await page.request.get(f.url);
  expect(response.status()).toBe(404);
  await page.goto(f.url);
  await expect(page.getByRole("heading", { name: /not (found|available)/i }).first()).toBeVisible();
  await page.goto("/locations");
  await expect(page.getByText(f.title)).toHaveCount(0);
});

test("expired readiness hides a published placement from the list and the detail page", async ({ page }) => {
  const f = await createPublished(page);
  expect((await page.request.get(f.url)).status()).toBe(200);
  await expireReadiness(CATALOG_DB_FILE, f.siteId);
  expect((await page.request.get(f.url)).status()).toBe(404);
  await page.goto("/locations");
  await expect(page.getByText(f.title)).toHaveCount(0);
  const api = await page.request.get(`/api/v1/placements/${f.slug}`);
  expect(api.status()).toBe(404);
  // The editor says why.
  await page.goto(`/admin/locations/${f.siteId}`);
  await expect(page.getByTestId(`preview-${f.slug}`)).toContainText("A check no longer passes");
});

test("a placement with missing readiness cannot be published and the editor names what is missing", async ({ page }) => {
  const siteSlug = uniq("e2e-site");
  const slug = uniq("e2e-wall");
  const siteId = await createSite(page, siteSlug);
  await verifyReadiness(page, "RIGHTS");
  await addWall(page, slug, `Synthetic wall ${slug}`);
  const preview = page.getByTestId(`preview-${slug}`);
  await expect(preview).toContainText("Not ready to publish");
  for (const type of REQUIREMENTS.slice(1)) await expect(page.getByTestId(`readiness-${type}`)).toHaveText("Not recorded");
  await expect(page.getByRole("button", { name: "Publish" })).toHaveCount(0);
  expect((await page.request.get(`/locations/${slug}`)).status()).toBe(404);
  expect(siteId).not.toBe("");
});

test("approved price shows only once Settings allow it", async ({ page }) => {
  const f = await createPublished(page, { price: "1250.00", approvePrice: true });
  await page.goto(f.url);
  await expect(page.getByTestId("indicative-price")).toHaveCount(0);

  await page.goto("/admin/settings");
  await page.getByLabel("Allow approved prices on public pages").check();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  try {
    await page.goto(f.url);
    await expect(page.getByTestId("indicative-price")).toContainText("1,250.00");
    await expect(page.getByTestId("indicative-price")).toContainText("indicative");
  } finally {
    await page.goto("/admin/settings");
    await page.getByLabel("Allow approved prices on public pages").uncheck();
    await page.getByRole("button", { name: "Save settings" }).click();
    await expect(page.getByText("Settings saved.")).toBeVisible();
  }
});

test("axe finds no violations on /locations, a detail page, the editor and settings", async ({ page }) => {
  const f = await createPublished(page);
  for (const path of ["/locations", f.url, `/admin/locations/${f.siteId}`, "/admin/locations", "/admin/locations/new", "/admin/settings"]) {
    await page.goto(path);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations, path).toEqual([]);
  }
  // Open readiness and edit sections too, since closed details hide their controls.
  await page.goto(`/admin/locations/${f.siteId}`);
  for (const summary of await page.locator("summary").all()) await summary.click();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("no horizontal overflow at 320, 360, 768 and 1440", async ({ page }) => {
  const f = await createPublished(page);
  for (const path of ["/locations", f.url, `/admin/locations/${f.siteId}`, "/admin/locations", "/admin/settings"]) {
    await expectNoOverflow(page, path);
  }
});

test("sitemap lists a published placement and never an unpublished or private route", async ({ page }) => {
  const f = await createPublished(page);
  const body = await (await page.request.get("/sitemap.xml")).text();
  expect(body).toContain(`/locations/${f.slug}</loc>`);
  for (const hidden of ["/admin", "/api", "/login", "/privacy", "/terms"]) expect(body).not.toContain(`${hidden}<`);
  const draftSlug = uniq("e2e-draft");
  await createSite(page, uniq("e2e-site"));
  await addWall(page, draftSlug, `Synthetic wall ${draftSlug}`);
  expect(await (await page.request.get("/sitemap.xml")).text()).not.toContain(draftSlug);
});
