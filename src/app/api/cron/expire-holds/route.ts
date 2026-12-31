import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "@/db/client";
import { getEnv, isPilotPortalEnabled } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { expireDueHoldsSystem } from "@/modules/reservations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Upper bound of quotes one invocation may expire (held rows are bounded by a small multiple of it). */
export const CRON_EXPIRY_LIMIT = 50;

const NO_STORE = { "cache-control": "no-store" } as const;
const sha256 = (value: string) => createHash("sha256").update(value).digest();

/** Compares equal-length sha256 digests with timingSafeEqual, so neither content nor length leaks through timing. */
function authorized(header: string | null, secret: string): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? "");
  return timingSafeEqual(sha256(match?.[1] ?? ""), sha256(secret)) && match !== null;
}

/**
 * Secured expiry pass for quotes and holds. 404 when the pilot flag is off or CRON_SECRET is unset (the endpoint does
 * not exist), 401 for a missing or wrong bearer token. The body only carries counts. Not scheduled in vercel.json:
 * holds are also expired opportunistically on every quote read and write.
 */
export async function GET(request: Request): Promise<Response> {
  let secret: string | undefined;
  try {
    if (!isPilotPortalEnabled()) return new Response("Not found", { status: 404, headers: NO_STORE });
    secret = getEnv().CRON_SECRET;
  } catch {
    return new Response("Not found", { status: 404, headers: NO_STORE });
  }
  if (!secret) return new Response("Not found", { status: 404, headers: NO_STORE });
  if (!authorized(request.headers.get("authorization"), secret)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  try {
    const result = await expireDueHoldsSystem(getDb(), new Date(), CRON_EXPIRY_LIMIT);
    return Response.json(result, { status: 200, headers: NO_STORE });
  } catch (error) {
    logEvent("error", "cron expire-holds failed", { event: "cron.expire_holds_failed", errorName: error instanceof Error ? error.name : "unknown" });
    return Response.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}
