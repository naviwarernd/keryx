/**
 * Test-only: seeds a synthetic user (and optionally a staff row) plus a signed session cookie into the
 * disposable e2e database written by scripts/e2e-leads-server.ts. No Google, no network.
 * Run with: tsx --conditions react-server scripts/e2e-seed-session.ts <staff|non-staff|unverified|inactive> [email]
 * The optional email (synthetic, example.test) lets a spec seed the exact verified address an invitation was issued for.
 * Kind "member" takes <email|-> <organizationId> <ADVERTISER_ADMIN|ADVERTISER_VIEWER> and adds an ACTIVE membership.
 * Prints one JSON line: { name, value, email }. Refuses unless the test helpers allow it (APP_ENV=test).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../src/db/schema";
import { createTestSessionCookie, createTestUser } from "../src/modules/identity/testing";

type Kind = "staff" | "non-staff" | "unverified" | "inactive" | "member";

async function main(): Promise<void> {
  const kind = process.argv[2] as Kind;
  if (!["staff", "non-staff", "unverified", "inactive", "member"].includes(kind)) throw new Error("kind must be staff, non-staff, unverified, inactive or member");
  const info = JSON.parse(readFileSync(process.env.E2E_DB_INFO_FILE ?? ".e2e-leads-db.json", "utf8")) as { databaseUrl: string; authSecret: string };
  const pool = new Pool({ connectionString: info.databaseUrl, max: 1 });
  try {
    const db = drizzle(pool, { schema });
    const env = { ...process.env, APP_ENV: "test" };
    const given = process.argv[3];
    const email = given && given !== "-" ? given : `e2e-${kind}-${randomBytes(4).toString("hex")}@example.test`;
    const { id } = await createTestUser(db, { email, name: `Synthetic ${kind}`, emailVerified: kind !== "unverified" }, env);
    if (kind === "staff" || kind === "unverified" || kind === "inactive") {
      await db.insert(schema.staff).values({ userId: id, role: "ADMIN", active: kind !== "inactive" });
    }
    if (kind === "member") {
      const role = process.argv[5] === "ADVERTISER_VIEWER" ? "ADVERTISER_VIEWER" : "ADVERTISER_ADMIN";
      await db.insert(schema.membership).values({ organizationId: process.argv[4] ?? "", userId: id, role, status: "ACTIVE" });
    }
    const cookie = await createTestSessionCookie(db, { userId: id, secret: info.authSecret }, env);
    const separator = cookie.indexOf("=");
    console.log(JSON.stringify({ name: cookie.slice(0, separator), value: decodeURIComponent(cookie.slice(separator + 1)), email }));
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
