import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

export const MIGRATIONS_FOLDER = "./drizzle";

/** Applies committed migrations. Uses a single connection; idempotent when already applied. */
export async function runMigrations(connectionString: string, migrationsFolder = MIGRATIONS_FOLDER): Promise<void> {
  const pool = new Pool({ connectionString, max: 1 });
  pool.on("error", () => undefined);
  try {
    await migrate(drizzle(pool), { migrationsFolder });
  } finally {
    await pool.end();
  }
}

export function requireMigrationUrl(source: Record<string, string | undefined> = process.env): string {
  const url = source.DATABASE_MIGRATION_URL;
  if (!url) throw new Error("DATABASE_MIGRATION_URL is required to run migrations.");
  return url;
}
