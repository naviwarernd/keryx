import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { addWall, CATALOG_DB_FILE, createPublished, createSite, dbInfo, expectNoOverflow, inDays, placementId, seedHold, signInStaff, uniq, unitId } from "./helpers";

// Release B3 capacity editor against the catalog app (portal flag on, APP_ENV=test). Synthetic data only.
test.beforeEach(async ({ context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
});

test("a placement that is not eligible shows the blocked state with missing items and a link to the site", async ({ page }) => {
  const siteSlug = uniq("e2e-site");
  const slug = uniq("e2e-wall");
  const siteId = await createSite(page, siteSlug);
  await addWall(page, slug, `Synthetic wall ${slug}`);
  const id = await placementId(CATALOG_DB_FILE, slug);

  await page.goto("/admin/inventory");
  await expect(page.getByTestId("inventory-not-ready").locator("li", { hasText: slug })).toBeVisible();
  await expect(page.getByTestId("inventory-ready").locator("li", { hasText: slug })).toHaveCount(0);

  await page.goto(`/admin/inventory/${id}`);
  const blocked = page.getByTestId("inventory-blocked");
  await expect(blocked).toContainText("Not eligible for new inventory");
  await expect(blocked.getByRole("listitem").first()).toBeVisible();
  await expect(blocked.getByRole("link", { name: "Fix these on the site page" })).toHaveAttribute("href", `/admin/locations/${siteId}`);
  // No units and no way to create any while blocked.
  await expect(page.getByTestId("units-empty")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save capacity" })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("staff creates a wall unit with explicit dates; nothing is defaulted and repeating changes nothing", async ({ page }) => {
  const f = await createPublished(page);
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto(`/admin/inventory/${id}`);
  await expect(page.getByTestId("inventory-blocked")).toHaveCount(0);
  await expect(page.getByTestId("units-empty")).toBeVisible();
  await expect(page.locator("#cap-from")).toHaveValue("");
  await expect(page.locator("#cap-to")).toHaveValue("");

  // Dates are required: submitting with neither a date nor "open ended" is refused with a field message.
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-error")).toContainText("Review the highlighted fields");
  await expect(page.getByText("Enter the first active day, or tick open ended.")).toBeVisible();
  await expect(page.getByTestId("unit-WALL-1")).toHaveCount(0);

  await page.locator("#cap-from").fill(inDays(40));
  await page.locator("#cap-to").fill(inDays(400));
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  await expect(page.getByTestId("unit-WALL-1")).toContainText("Sellable");
  await expect(page.getByTestId("unit-list").getByRole("listitem")).toHaveCount(1);

  // Same entry again: a no-op.
  await page.locator("#cap-from").fill(inDays(40));
  await page.locator("#cap-to").fill(inDays(400));
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Nothing changed");

  // The list now shows it with its counts.
  await page.goto("/admin/inventory");
  await expect(page.getByTestId("inventory-ready").locator("li", { hasText: f.title })).toContainText("1 paid, 0 host");
});

test("staff creates a screen unit set from explicit counts; the 8 and 2 example is help text only", async ({ page }) => {
  const f = await createPublished(page, { format: "SCREEN" });
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto(`/admin/inventory/${id}`);
  await expect(page.getByTestId("illustration")).toContainText("Illustration only, not a default");
  await expect(page.locator("#cap-paid")).toHaveValue("");
  await expect(page.locator("#cap-host")).toHaveValue("");

  await page.locator("#cap-paid").fill("3");
  await page.locator("#cap-host").fill("1");
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  const list = page.getByTestId("unit-list");
  await expect(list.getByRole("listitem")).toHaveCount(4);
  for (const key of ["PAID-01", "PAID-02", "PAID-03"]) await expect(page.getByTestId(`unit-${key}`)).toContainText("Sellable");
  await expect(page.getByTestId("unit-HOST-01")).toContainText("never sellable");

  // Pausing one unit is a per-unit change.
  await page.getByRole("form", { name: "Update PAID-03" }).getByLabel("State of PAID-03").selectOption("PAUSED");
  await page.getByRole("button", { name: "Save PAID-03" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Unit saved.");
  await expect(page.getByTestId("unit-PAID-03")).toContainText("Paused");

  await page.goto("/admin/inventory");
  await expect(page.getByTestId("inventory-ready").locator("li", { hasText: f.title })).toContainText("3 paid, 1 host");
});

test("a shrink that would cut off a seeded reservation is refused and nothing changes", async ({ page }) => {
  const f = await createPublished(page, { format: "SCREEN" });
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto(`/admin/inventory/${id}`);
  await page.locator("#cap-paid").fill("2");
  await page.locator("#cap-host").fill("0");
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");

  await seedHold(CATALOG_DB_FILE, await unitId(CATALOG_DB_FILE, id, "PAID-02"), "2098-01-01", "2098-01-08");

  await page.locator("#cap-paid").fill("1");
  await page.locator("#cap-host").fill("0");
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-error")).toContainText("active reservation overlaps");
  await expect(page.getByTestId("unit-PAID-02")).toContainText("Active");
  await expect(page.getByTestId("unit-list").getByRole("listitem")).toHaveCount(2);

  // Retiring the reserved unit directly is refused the same way.
  await page.getByRole("form", { name: "Update PAID-02" }).getByLabel("State of PAID-02").selectOption("RETIRED");
  await page.getByRole("button", { name: "Save PAID-02" }).click();
  await expect(page.getByTestId("inventory-error")).toContainText("active reservation overlaps");
  await expect(page.getByTestId("unit-PAID-02")).toContainText("Active");
});

test("an approval that expires within 30 days is called out on both pages", async ({ page }) => {
  const f = await createPublished(page, { validUntil: inDays(10) });
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto("/admin/inventory");
  const notice = page.getByTestId("expiring-notice");
  await expect(notice).toContainText("expiring within 30 days");
  await expect(notice.getByRole("link", { name: `Synthetic site ${f.siteSlug}` }).first()).toBeVisible();
  await page.goto(`/admin/inventory/${id}`);
  await expect(page.getByTestId("expiring-notice")).toContainText("An approval expires soon");
});

test("the capacity API round trips and refuses a stale version", async ({ page }) => {
  const f = await createPublished(page);
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  const origin = { origin: dbInfo(CATALOG_DB_FILE).origin };
  const read = await page.request.get(`/api/v1/admin/inventory?placementId=${id}`);
  expect(read.status()).toBe(200);
  expect(read.headers()["cache-control"]).toContain("no-store");
  const { data } = (await read.json()) as { data: { placement: { version: number }; units: unknown[]; eligibility: { eligible: boolean } } };
  expect(data.eligibility.eligible).toBe(true);
  expect(data.units).toEqual([]);
  const body = { expectedVersion: data.placement.version, activeFrom: null, activeLastDay: null };
  const created = await page.request.post(`/api/v1/admin/placements/${id}/units`, { data: body, headers: origin });
  expect(created.status()).toBe(200);
  const stale = await page.request.post(`/api/v1/admin/placements/${id}/units`, { data: { ...body, expectedVersion: body.expectedVersion + 5 }, headers: origin });
  expect(stale.status()).toBe(409);
});

test("axe finds no violations on both inventory pages, with every control open", async ({ page }) => {
  const f = await createPublished(page, { format: "SCREEN", validUntil: inDays(10) });
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto(`/admin/inventory/${id}`);
  await page.locator("#cap-paid").fill("2");
  await page.locator("#cap-host").fill("1");
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  for (const path of ["/admin/inventory", `/admin/inventory/${id}`]) {
    await page.goto(path);
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations, path).toEqual([]);
  }
});

test("the capacity form works from the keyboard alone", async ({ page }) => {
  const f = await createPublished(page, { format: "SCREEN" });
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto(`/admin/inventory/${id}`);
  await page.locator("#cap-paid").focus();
  await page.keyboard.type("2");
  await page.keyboard.press("Tab");
  await expect(page.locator("#cap-host")).toBeFocused();
  await page.keyboard.type("0");
  for (const name of ["Open ended (no first day)", "Open ended (no last day)"]) {
    await page.getByLabel(name).focus();
    await page.keyboard.press("Space");
    await expect(page.getByLabel(name)).toBeChecked();
  }
  await page.getByRole("button", { name: "Save capacity" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  await expect(page.getByTestId("unit-list").getByRole("listitem")).toHaveCount(2);
});

test("no horizontal overflow at 320, 360, 768 and 1440", async ({ page }) => {
  const f = await createPublished(page, { format: "SCREEN", validUntil: inDays(10) });
  const id = await placementId(CATALOG_DB_FILE, f.slug);
  await page.goto(`/admin/inventory/${id}`);
  await page.locator("#cap-paid").fill("8");
  await page.locator("#cap-host").fill("2");
  await page.getByLabel("Open ended (no first day)").check();
  await page.getByLabel("Open ended (no last day)").check();
  await page.getByRole("button", { name: "Save capacity" }).click();
  await expect(page.getByTestId("inventory-notice")).toContainText("Capacity saved.");
  for (const path of ["/admin/inventory", `/admin/inventory/${id}`]) await expectNoOverflow(page, path);
});
