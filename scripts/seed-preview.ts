import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../src/db/schema";
import { assertPreviewSeedAllowed, parseDatabaseLabel, seedDevelopment } from "../src/db/seed";

/**
 * Seeds the same clearly synthetic data as db:seed into a PREVIEW database, behind extra guards.
 * Requires APP_ENV=preview, SEED_CONFIRM_SYNTHETIC=yes and --database-label=<database name or host>.
 */
async function main(): Promise<void> {
  assertPreviewSeedAllowed(process.env, parseDatabaseLabel(process.argv.slice(2), process.env));
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to seed.");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await seedDevelopment(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
  console.log("Synthetic preview seed applied.");
}

main().catch((error: unknown) => {
  // Message only: connection strings must never be printed.
  console.error(error instanceof Error ? error.message : "Seed failed.");
  process.exit(1);
});
