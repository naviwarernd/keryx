import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";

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

export async function publish(page: Page, title: string): Promise<void> {
  const form = page.getByRole("form", { name: `Publish ${title}` });
  await form.getByLabel("Sign-off reason (required)").fill("Synthetic test sign-off");
  await form.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText(/Placement published/)).toBeVisible();
}

/** Creates a site with all six readiness checks verified, one wall placement, and publishes it. */
export async function createPublished(page: Page, opts: { area?: string; price?: string; approvePrice?: boolean; label?: string } = {}): Promise<Fixture> {
  const siteSlug = uniq("e2e-site");
  const slug = uniq("e2e-wall");
  const title = `Synthetic wall ${opts.label ?? slug}`;
  const siteId = await createSite(page, siteSlug, opts.area);
  for (const type of REQUIREMENTS) await verifyReadiness(page, type);
  await addWall(page, slug, title, opts);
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
