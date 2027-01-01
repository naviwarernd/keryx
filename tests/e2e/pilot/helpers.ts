import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { expect, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { dbInfo, pool } from "../catalog/helpers";
export { approveCreativeInUi, bookingIdFromUrl, createOrganization, createSellableScreen, createSellableWall, dbInfo, expireReadiness, inDays, memberBrowser, organizationOfBookingRow, placementId, pool, recordPayment, signInStaff, syntheticPng, takeBookingLive, uniq, verifyFirstPayment } from "../catalog/helpers";

// Everything in tests/e2e/pilot runs against scripts/e2e-pilot-server.ts: a disposable database, APP_ENV=test, the in-memory test storage adapter
// and the APP_ENV=test session helper. Real Google sign-in is never attempted and is NOT verified by these tests. All data is synthetic.
export const PILOT_DB_FILE = ".e2e-pilot-db.json";

/** Screenshots are captured only on request (SCREENSHOTS=1), like the other screenshot specs. Every image shows synthetic test fixtures. */
export async function shot(page: Page, name: string, width = 1440): Promise<void> {
  if (!process.env.SCREENSHOTS) return;
  mkdirSync("docs/screenshots", { recursive: true });
  await page.setViewportSize({ width, height: 900 });
  await page.screenshot({ path: `docs/screenshots/journey-${name}-${width}.png`, fullPage: true });
}

/** A browser context signed in as a seeded verified user that is neither staff nor a member (the invitee, until they accept). */
export async function nonStaffBrowser(browser: Browser, email: string): Promise<{ context: BrowserContext; page: Page }> {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "non-staff", email], {
    env: { ...process.env, APP_ENV: "test", E2E_DB_INFO_FILE: PILOT_DB_FILE },
    encoding: "utf8",
  });
  const s = JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
  const origin = dbInfo(PILOT_DB_FILE).origin;
  const context = await browser.newContext({ baseURL: origin });
  await context.addCookies([{ name: s.name, value: s.value, url: origin, httpOnly: true, sameSite: "Lax" }]);
  return { context, page: await context.newPage() };
}

/** Imports share a per-staff export rate limit (10 a minute): wait it out. */
export async function clickWithRetry(page: Page, name: string | RegExp, done: Locator): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.getByRole("button", { name }).click();
    const limited = page.getByTestId("import-error").filter({ hasText: "Too many imports" });
    await expect(done.or(limited)).toBeVisible();
    if (await done.isVisible()) return;
    await page.waitForTimeout(12_000);
  }
  throw new Error("still rate limited");
}

/** Synthetic booking ids in URLs such as /admin/quotes/<uuid>. */
export const idAfter = (url: string, segment: string): string => url.split(`${segment}/`)[1]?.split(/[?#]/)[0] ?? "";

/**
 * SIMULATION of time passing, for the disposable test database only. The product refuses to complete a booking before its exclusive end date and
 * to approve a statement before its month ends, and the booking row is immutable by trigger, so the journey moves the synthetic dates with
 * session_replication_role = replica (superuser, this transaction only). Each call site says what it simulates.
 */
export async function simulateTimePassing(sql: string, params: unknown[]): Promise<void> {
  const client = await pool(PILOT_DB_FILE).connect();
  try {
    await client.query("begin");
    await client.query("set local session_replication_role = replica");
    await client.query(sql, params);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
