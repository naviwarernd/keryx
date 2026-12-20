/**
 * Owner-run, one-off: grants the initial ADMIN to one verified existing user.
 *
 *   pnpm admin:bootstrap --user-id <id>
 *   pnpm admin:bootstrap --email <verified email>
 *
 * Uses DATABASE_MIGRATION_URL (direct, privileged connection) and falls back to DATABASE_URL.
 * Idempotent for the same user, refuses when another ADMIN exists, never runs from a browser.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../src/db/schema";
import { bootstrapAdmin } from "../src/modules/identity/bootstrap";
import { parseBootstrapArgs } from "../src/modules/identity/bootstrap-args";

async function main(): Promise<void> {
  const identity = parseBootstrapArgs(process.argv.slice(2));
  const url = process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_MIGRATION_URL (or DATABASE_URL) is required.");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const result = await bootstrapAdmin(drizzle(pool, { schema }), identity);
    console.log(result.outcome === "CREATED" ? `ADMIN granted to ${result.userId}.` : `${result.userId} is already the ADMIN. No change.`);
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  // Message only: connection strings must never be printed.
  console.error(`Bootstrap failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exit(1);
});
