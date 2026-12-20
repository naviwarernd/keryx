import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../src/db/schema";
import { assertSeedAllowed, seedDevelopment } from "../src/db/seed";

async function main(): Promise<void> {
  assertSeedAllowed(process.env);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required to seed.");
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await seedDevelopment(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
  console.log("Synthetic development seed applied.");
}

main().catch((error: unknown) => {
  // Message only: connection strings must never be printed.
  console.error(error instanceof Error ? error.message : "Seed failed.");
  process.exit(1);
});
