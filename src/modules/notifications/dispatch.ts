import "server-only";
import { getDb, type Database } from "@/db/client";
import { getEnv, type Env } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { createEmailAdapter } from "./email";
import type { EmailAdapter } from "./email/types";
import { processForResource, processOutbox, type ProcessResult } from "./worker";

/** Upper bound on how long a request-triggered delivery waits. The cron worker recovers anything left over. */
export const DISPATCH_TIMEOUT_MS = 5000;

export type DispatchDeps = {
  db?: () => Database;
  env?: () => Env;
  adapter?: (env: Env) => EmailAdapter;
  timeoutMs?: number;
};

function setup(deps: DispatchDeps) {
  const env = (deps.env ?? getEnv)();
  const db = (deps.db ?? getDb)();
  const adapter = (deps.adapter ?? ((e: Env) => createEmailAdapter(e)))(env);
  return { db, adapter, opts: { ownerTo: env.LEAD_NOTIFICATION_TO, appUrl: env.APP_URL } };
}

async function bounded<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Best effort delivery for one lead right after it commits. Never throws and never reports provider
 * detail: failures stay in the outbox (state and safe codes) for retry by the worker or an admin.
 */
export async function deliverForLead(leadId: string, deps: DispatchDeps = {}): Promise<ProcessResult | null> {
  try {
    const { db, adapter, opts } = setup(deps);
    const result = await bounded(processForResource(db, adapter, leadId, opts), deps.timeoutMs ?? DISPATCH_TIMEOUT_MS);
    if (result === "timeout") {
      logEvent("warn", "outbox dispatch timed out", { event: "outbox.dispatch_timeout" });
      return null;
    }
    return result;
  } catch (error) {
    logEvent("warn", "outbox dispatch failed", { event: "outbox.dispatch_failed", errorName: error instanceof Error ? error.name : "unknown" });
    return null;
  }
}

/** One bounded worker pass (used by the cron endpoint). Throws on setup errors so the caller can report them. */
export async function runOutboxBatch(limit: number, deps: DispatchDeps = {}): Promise<ProcessResult> {
  const { db, adapter, opts } = setup(deps);
  return processOutbox(db, adapter, { ...opts, limit });
}
