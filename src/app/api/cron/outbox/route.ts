import { createHash, timingSafeEqual } from "node:crypto";
import { getEnv } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { runOutboxBatch } from "@/modules/notifications/dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Upper bound of rows one invocation may claim. */
export const CRON_BATCH_LIMIT = 25;

const NO_STORE = { "cache-control": "no-store" } as const;
const sha256 = (value: string) => createHash("sha256").update(value).digest();

/** Compares equal-length sha256 digests with timingSafeEqual, so neither content nor length leaks through timing. */
function authorized(header: string | null, secret: string): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  return timingSafeEqual(sha256(match?.[1] ?? ""), sha256(secret)) && match !== null;
}

/**
 * Secured outbox worker pass. 404 when CRON_SECRET is unset (the endpoint does not exist),
 * 401 for a missing or wrong bearer token. The body only carries counts.
 */
export async function GET(request: Request): Promise<Response> {
  let secret: string | undefined;
  try {
    secret = getEnv().CRON_SECRET;
  } catch {
    return new Response("Not found", { status: 404, headers: NO_STORE });
  }
  if (!secret) return new Response("Not found", { status: 404, headers: NO_STORE });
  if (!authorized(request.headers.get("authorization"), secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  try {
    const result = await runOutboxBatch(CRON_BATCH_LIMIT);
    return Response.json(result, { status: 200, headers: NO_STORE });
  } catch (error) {
    logEvent("error", "cron outbox failed", { event: "cron.outbox_failed", errorName: error instanceof Error ? error.name : "unknown" });
    return Response.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}
