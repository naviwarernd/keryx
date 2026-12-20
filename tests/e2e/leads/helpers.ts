import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test as base, type Page } from "@playwright/test";
import { Pool } from "pg";

type DbInfo = { databaseUrl: string; origin: string; authSecret: string };

/** Written by scripts/e2e-leads-server.ts once its disposable database is migrated and the app is built. */
export function dbInfo(): DbInfo {
  return JSON.parse(readFileSync(".e2e-leads-db.json", "utf8")) as DbInfo;
}

let pool: Pool | undefined;
export function db(): Pool {
  pool ??= new Pool({ connectionString: dbInfo().databaseUrl, max: 2 });
  return pool;
}

/** Every test gets its own rate-limit bucket through x-real-ip (the service trusts it, see src/lib/client-source.ts). */
export function randomIp(): string {
  const b = randomBytes(3);
  return `10.${b[0]}.${b[1]}.${(b[2] ?? 0) % 250 + 1}`;
}

export const test = base.extend<{ ip: string; email: string }>({
  ip: async ({}, provide) => provide(randomIp()),
  email: async ({}, provide) => provide(`e2e-${randomBytes(5).toString("hex")}@example.test`),
  context: async ({ context, ip }, provide) => {
    await context.setExtraHTTPHeaders({ "x-real-ip": ip });
    await provide(context);
  },
});
export { expect };

export async function leadsByEmail(email: string) {
  const result = await db().query<{ reference: string; type: string; utm_source: string | null; marketing_opt_in_at: Date | null; host_type: string | null }>(
    "select reference, type, utm_source, marketing_opt_in_at, host_type from lead where normalized_email = $1",
    [email],
  );
  return result.rows;
}

export async function fillAdvertiser(page: Page, email: string, name = "Ama Synthetic") {
  await page.locator("#f-name").fill(name);
  await page.locator("#f-organization").fill("Synthetic Test Co");
  await page.locator("#f-email").fill(email);
  await page.locator("#f-interest").selectOption("WALL");
  await page.locator("#f-area").fill("Osu");
  await page.locator("#f-privacyAcknowledged").check();
}

export async function fillPartner(page: Page, email: string) {
  await page.locator("#f-name").fill("Kojo Synthetic");
  await page.locator("#f-organization").fill("Synthetic Venue");
  await page.locator("#f-email").fill(email);
  await page.locator("#f-hostType").selectOption("WALL_OWNER");
  await page.locator("#f-venueCategory").fill("Shop");
  await page.locator("#f-area").fill("Osu");
  await page.locator("#f-privacyAcknowledged").check();
}

export async function openAdvertiser(page: Page, query = "") {
  await page.goto(`/request-quote${query}`);
  await expect(page.getByRole("button", { name: "Send request" })).toBeEnabled();
}

export async function openPartner(page: Page) {
  await page.goto("/partners");
  await expect(page.getByRole("button", { name: "Send enquiry" })).toBeEnabled();
}

/** A valid body for direct API tests. The captcha token is the documented offline test token. */
export function apiBody(email: string, overrides: Record<string, unknown> = {}) {
  return {
    type: "ADVERTISER",
    name: "Api Synthetic",
    organization: "Api Test Co",
    email,
    interest: "WALL",
    area: "Osu",
    privacyAcknowledged: true,
    privacyVersion: "v1",
    marketingOptIn: false,
    captchaToken: "XXXX.DUMMY.TOKEN.XXXX",
    ...overrides,
  };
}

/** Inserts a synthetic lead straight into the disposable e2e database. Returns its id and reference. */
export async function insertLead(overrides: { type?: "ADVERTISER" | "HOST"; state?: string; name?: string; organization?: string; email?: string; createdAt?: Date } = {}) {
  const reference = `KX-${randomBytes(4).toString("hex").toUpperCase()}`;
  const email = overrides.email ?? `seed-${randomBytes(4).toString("hex")}@example.test`;
  const result = await db().query<{ id: string }>(
    `insert into lead (reference, type, state, name, organization, normalized_email, product_interest, area, brief, consent_version, consent_ack_at, created_at)
     values ($1, $2, $3, $4, $5, $6, 'WALL', 'Osu', 'Synthetic brief for testing only.', 'v1', now(), $7) returning id`,
    [reference, overrides.type ?? "ADVERTISER", overrides.state ?? "NEW", overrides.name ?? "Ama Synthetic", overrides.organization ?? "Synthetic Test Co", email, overrides.createdAt ?? new Date()],
  );
  return { id: result.rows[0]?.id ?? "", reference, email };
}
