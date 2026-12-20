import "server-only";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/lib/env";
import * as schema from "./schema";

/** Serverless friendly: few connections per instance, idle ones released quickly. */
export const POOL_MAX = 5;
export const POOL_IDLE_TIMEOUT_MS = 10_000;
export const POOL_CONNECTION_TIMEOUT_MS = 5_000;

export type Database = NodePgDatabase<typeof schema>;
/** Either the pool-backed database or an open transaction. Repos accept this and never open their own. */
export type DbExecutor = Pick<Database, "select" | "insert" | "update" | "delete" | "execute">;

let pool: Pool | undefined;
let database: Database | undefined;

/** Lazily creates the pool on first use, so importing this module or building never connects. */
export function getDb(): Database {
  if (database) return database;
  const { DATABASE_URL } = getEnv();
  if (!DATABASE_URL) {
    throw new Error("DATABASE_URL is required to use the database.");
  }
  pool = new Pool({
    connectionString: DATABASE_URL,
    max: POOL_MAX,
    idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
  });
  // An idle client error must not crash the process.
  pool.on("error", () => undefined);
  database = drizzle(pool, { schema });
  return database;
}

/** Closes the pool (scripts and tests). */
export async function closeDb(): Promise<void> {
  const current = pool;
  pool = undefined;
  database = undefined;
  await current?.end();
}
