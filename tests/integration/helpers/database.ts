import { randomBytes } from "node:crypto";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { runMigrations } from "../../../src/db/migrate";
import * as schema from "../../../src/db/schema";

export function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error("TEST_DATABASE_URL is not set. Run integration tests with `pnpm test:integration`.");
  }
  return url;
}

function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

export interface TestDatabase {
  url: string;
  name: string;
  pool: Pool;
  db: NodePgDatabase<typeof schema>;
  drop: () => Promise<void>;
}

/** Creates a fresh EMPTY database (no migrations applied). */
export async function createEmptyDatabase(): Promise<TestDatabase> {
  const name = `keryx_test_${randomBytes(6).toString("hex")}`;
  const admin = new Pool({ connectionString: adminUrl(), max: 1 });
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = withDatabase(adminUrl(), name);
  const pool = new Pool({ connectionString: url, max: 10 });
  // DROP DATABASE ... WITH (FORCE) terminates any session still open (SQLSTATE 57P01). An idle client
  // that reports that must not become an unhandled 'error' event and fail an otherwise green file.
  pool.on("error", () => undefined);
  return {
    url,
    name,
    pool,
    db: drizzle(pool, { schema }),
    drop: async () => {
      await pool.end();
      const cleanup = new Pool({ connectionString: adminUrl(), max: 1 });
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

/** Creates a fresh empty database and applies the committed migrations through the real migrator. */
export async function createMigratedDatabase(): Promise<TestDatabase> {
  const database = await createEmptyDatabase();
  await runMigrations(database.url);
  return database;
}
