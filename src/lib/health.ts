import "server-only";
import type { Database } from "@/db/client";
import { sql } from "drizzle-orm";

export const HEALTH_DB_TIMEOUT_MS = 2_000;

export type HealthPayload = { status: "ok" | "degraded"; version: string; appEnv: string; db: boolean };

/** Resolves true when `SELECT 1` succeeds within the timeout. Never throws and never exposes the error. */
export async function pingDatabase(getDatabase: () => Database, timeoutMs = HEALTH_DB_TIMEOUT_MS): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const ping = Promise.resolve()
      .then(() => getDatabase().execute(sql`select 1`))
      .then(() => true)
      .catch(() => false);
    return await Promise.race([ping, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function buildHealthPayload(input: { version: string; appEnv: string; db: boolean }): HealthPayload {
  return { status: input.db ? "ok" : "degraded", version: input.version, appEnv: input.appEnv, db: input.db };
}
