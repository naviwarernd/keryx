import "server-only";
import { eq } from "drizzle-orm";
import { getDb, type Database } from "@/db/client";
import { user } from "@/db/schema";
import { getEnv, isPilotPortalEnabled } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { AdminError } from "@/modules/admin/errors";
import { adminRoute, jsonError, newRequestId, type AdminRouteContext } from "@/modules/admin/http";
import { checkAdminRateLimit, type AdminRateRule } from "@/modules/admin/rate-limit";
import { getAuth } from "@/modules/identity/auth";
import { isTrustedOrigin } from "@/modules/leads/service";
import { headers as nextHeaders } from "next/headers";
import { PortalError } from "./errors";

/** Failed and successful acceptance attempts both count: a stolen session cannot guess tokens quickly. */
export const PORTAL_ACCEPT_LIMIT: AdminRateRule = { purpose: "portal_accept", windowMs: 15 * 60_000, max: 10 };

const notFound = (requestId: string) => jsonError(404, "NOT_FOUND", "Not found.", requestId);

/** Flag first, before any session or database read. With the flag off the route is indistinguishable from a missing one. */
export function flagOff(): boolean {
  return !isPilotPortalEnabled();
}

/** Staff Route Handler for the organizations API: flag check, then the standard adminRoute guard chain. */
export async function organizationsAdminRoute(
  request: Request,
  options: { mutating: boolean },
  run: (ctx: AdminRouteContext) => Promise<Response>,
): Promise<Response> {
  if (flagOff()) return notFound(newRequestId());
  return adminRoute(request, options, run);
}

export type PortalRouteContext = { userId: string; db: Database; requestId: string; request: Request };

/**
 * Portal Route Handler for a signed-in user who is not necessarily a member yet (invitation acceptance).
 * Order: flag, trusted origin, session (read from the database), email verified, per-user rate limit, handler.
 * Staff status is irrelevant here. Every response is private and no-store.
 */
export async function portalSessionRoute(
  request: Request,
  options: { rateLimit?: AdminRateRule },
  run: (ctx: PortalRouteContext) => Promise<Response>,
): Promise<Response> {
  const requestId = newRequestId();
  if (flagOff()) return notFound(requestId);
  try {
    if (!isTrustedOrigin(request.headers.get("origin"), getEnv())) {
      return jsonError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.", requestId);
    }
    const current = await getAuth().api.getSession({ headers: await nextHeaders() });
    if (!current) return jsonError(401, "UNAUTHENTICATED", "Sign in to continue.", requestId);
    const db = getDb();
    const [account] = await db.select({ emailVerified: user.emailVerified }).from(user).where(eq(user.id, current.session.userId)).limit(1);
    if (!account) return jsonError(401, "UNAUTHENTICATED", "Sign in to continue.", requestId);
    if (account.emailVerified !== true) return jsonError(403, "FORBIDDEN", "Access denied.", requestId);
    if (options.rateLimit) {
      const decision = await checkAdminRateLimit(db, { secret: getEnv().RATE_LIMIT_HMAC_SECRET, staffUserId: current.session.userId, rule: options.rateLimit });
      if (decision.limited) {
        const response = jsonError(429, "RATE_LIMITED", "Too many requests. Please try again later.", requestId);
        response.headers.set("Retry-After", String(decision.retryAfterSeconds));
        return response;
      }
    }
    return await run({ userId: current.session.userId, db, requestId, request });
  } catch (error) {
    if (error instanceof PortalError) return jsonError(error.status, error.code, error.message, requestId);
    if (error instanceof AdminError) return jsonError(error.status, error.code, error.message, requestId, error.fields);
    logEvent("error", "portal.unhandled", { requestId, event: "portal.unhandled", errorName: error instanceof Error ? error.name : "unknown" });
    return jsonError(500, "INTERNAL_ERROR", "Something went wrong. Please try again.", requestId);
  }
}
