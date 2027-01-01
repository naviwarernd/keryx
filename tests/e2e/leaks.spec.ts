import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// Client bundles ship to every visitor. They must hold no server secret name or value, no database
// driver or ORM code, and only the intended NEXT_PUBLIC_* variables.
const BUILDS = [".next", ".next-e2e-leads", ".next-e2e-catalog"];
const SECRET_NAMES = [
  "DATABASE_URL", "DATABASE_MIGRATION_URL", "BETTER_AUTH_SECRET", "RESEND_API_KEY", "TURNSTILE_SECRET_KEY",
  "RATE_LIMIT_HMAC_SECRET", "CRON_SECRET", "GOOGLE_CLIENT_SECRET", "BLOB_READ_WRITE_TOKEN", "BLOB_WEBHOOK_PUBLIC_KEY",
];
// Release B (B11): environment names, server-only identifiers and private column names that must never reach a browser bundle. The portal and admin
// client components (creative upload, renewal, invitation, delivery import, evidence upload) are in these chunks; the server modules behind them are not.
const RELEASE_B_ENV_NAMES = [
  "ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "CREATIVE_ALLOW_MP4", "CREATIVE_QUARANTINE_RETENTION_DAYS", "CREATIVE_UPLOAD_TOKEN_TTL_SECONDS", "BLOB_STORE_ID",
  "PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF", "CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF",
];
const RELEASE_B_SERVER_IDENTIFIERS = [
  "MemoryMediaStore", "createUploadTarget", "clientUpload", "assertActiveAdmin", "guardStaffRoute", "checkAdminRateLimit", "pg_advisory_xact_lock", "requireMember", "resolveMemberAccess",
  "purgeExpiredAssets", "expireDueHoldsSystem", "recordAuditEvent", "getCreativeRuntime",
];
const PRIVATE_COLUMNS = [
  "storage_key", "scan_override_reason", "clearance_ref", "normalized_reference", "terms_snapshot", "tax_snapshot", "private_address", "private_contact", "billing_contact",
  "allocation_rationale", "schedule_snapshot", "settlement_payout", "host_agreement", "external_reference",
];
// A marker that only exists in a Release B portal client component: proves the scan really covers the portal chunks and is not vacuous.
const RELEASE_B_CLIENT_MARKERS = ["renewal-open"];
const SERVER_MARKERS = ["drizzle", "postgres://", "postgresql://", "pg-pool", "pg-protocol", "node-postgres", "embedded-postgres"];
// The last two are names only, read lazily by better-auth's client env helper. This project never sets them.
const ALLOWED_PUBLIC = new Set(["NEXT_PUBLIC_AUTH_URL", "NEXT_PUBLIC_BETTER_AUTH_URL", "NEXT_PUBLIC_SITE_URL", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "NEXT_PUBLIC_WHATSAPP_NUMBER", "NEXT_PUBLIC_CONTACT_EMAIL"]);

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(js|css|html|json|txt|map)$/.test(entry)) yield path;
  }
}

// better-auth's client bundle ships an env-reading helper that lists the NAME BETTER_AUTH_SECRET as a lazy
// getter (`get BETTER_AUTH_SECRET(){return h("BETTER_AUTH_SECRET")}`). It holds no value: a browser has no
// process.env. Only that exact library shape is tolerated; the value check below is not relaxed.
const BETTER_AUTH_ENV_HELPER = /get BETTER_AUTH_SECRET\(\)\{return \w+\("BETTER_AUTH_SECRET"\)\}/g;

function scan(build: string): { text: string; count: number } {
  let text = "";
  let count = 0;
  for (const file of files(join(build, "static"))) {
    text += `\n${readFileSync(file, "utf8").replace(BETTER_AUTH_ENV_HELPER, "")}`;
    count++;
  }
  return { text, count };
}

for (const build of BUILDS) {
  test(`${build}/static has no server secrets, driver code or unintended public variables`, () => {
    test.skip(!existsSync(join(build, "static")), `${build} was not built`);
    const { text, count } = scan(build);
    expect(count).toBeGreaterThan(5);
    for (const name of SECRET_NAMES) expect(text, `${name} in ${build}`).not.toContain(name);
    for (const marker of SERVER_MARKERS) expect(text.toLowerCase(), `${marker} in ${build}`).not.toContain(marker);
    const publicNames = new Set(text.match(/NEXT_PUBLIC_[A-Z0-9_]+/g) ?? []);
    for (const name of publicNames) expect(ALLOWED_PUBLIC.has(name), `${name} is not an intended public variable`).toBe(true);
  });
}

for (const build of BUILDS) {
  test(`${build}/static holds Release B portal and admin client code but none of its server-side names`, () => {
    test.skip(!existsSync(join(build, "static")), `${build} was not built`);
    const { text } = scan(build);
    for (const marker of RELEASE_B_CLIENT_MARKERS) expect(text, `${marker} missing: the Release B client chunks are not in ${build}, so this scan would prove nothing`).toContain(marker);
    for (const name of RELEASE_B_ENV_NAMES) expect(text, `${name} in ${build}`).not.toContain(name);
    for (const name of RELEASE_B_SERVER_IDENTIFIERS) expect(text, `${name} in ${build}`).not.toContain(name);
    for (const name of PRIVATE_COLUMNS) expect(text, `${name} in ${build}`).not.toContain(name);
  });

  test(`${build}/static ships no browser source maps`, () => {
    test.skip(!existsSync(join(build, "static")), `${build} was not built`);
    const maps = [...files(join(build, "static"))].filter((f) => f.endsWith(".map"));
    expect(maps, "browser source maps would publish source").toEqual([]);
  });
}

test("the leads build holds none of its generated secret values in client files or public HTML", async ({ request }) => {
  test.skip(!existsSync(".e2e-leads-db.json") || !existsSync(join(".next-e2e-leads", "static")), "leads build not present");
  const info = JSON.parse(readFileSync(".e2e-leads-db.json", "utf8")) as { databaseUrl: string; authSecret: string; origin: string };
  const { text } = scan(".next-e2e-leads");
  const password = new URL(info.databaseUrl).password;
  for (const value of [info.authSecret, info.databaseUrl, password].filter((v) => v.length >= 8)) expect(text).not.toContain(value);
  const html = await (await request.get(`${info.origin}/request-quote`)).text();
  for (const value of [info.authSecret, info.databaseUrl, password].filter((v) => v.length >= 8)) expect(html).not.toContain(value);
});
