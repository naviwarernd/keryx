import "server-only";
import { eq } from "drizzle-orm";
import { getDb, type Database } from "@/db/client";
import { booking, fileAsset } from "@/db/schema";
import { getEnv } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { AdminError } from "@/modules/admin/errors";
import { jsonError, newRequestId } from "@/modules/admin/http";
import { checkAdminRateLimit, type AdminRateRule } from "@/modules/admin/rate-limit";
import { getAuth } from "@/modules/identity/auth";
import { MemberAccessError, requireMember } from "@/modules/identity/membership-access";
import type { MemberContext } from "@/modules/identity/membership-policy";
import { isUuid } from "@/modules/leads/query";
import { isTrustedOrigin } from "@/modules/leads/service";
import { flagOff } from "@/modules/organizations/http";
import { headers as nextHeaders } from "next/headers";
import type { ServedAsset } from "./service";

/** Per-user bounds for the creative portal API: token requests and completions are cheap but write rows. */
export const PORTAL_CREATIVE_WRITE_LIMIT: AdminRateRule = { purpose: "portal_creative_write", windowMs: 60_000, max: 20 };
export const PORTAL_CREATIVE_READ_LIMIT: AdminRateRule = { purpose: "portal_creative_read", windowMs: 60_000, max: 120 };

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export type PortalMemberRouteContext = { member: MemberContext; db: Database; requestId: string; request: Request };

/**
 * Portal Route Handler scoped to the organization that OWNS the addressed record. Order: flag (404, nothing read), trusted origin on
 * mutations, session (401), owning organization looked up by id only to select among the caller's memberships (never authority), active
 * membership check (staff without membership, other organizations and revoked members are all 404), rate limit, handler.
 * Capability (viewer denied) is checked again by the service. Every response is private and no-store.
 */
export async function portalMemberRoute(
  request: Request,
  options: { mutating: boolean; rateLimit: AdminRateRule; organizationOf: (db: Database) => Promise<string | null> },
  run: (ctx: PortalMemberRouteContext) => Promise<Response>,
): Promise<Response> {
  const requestId = newRequestId();
  if (flagOff()) return jsonError(404, "NOT_FOUND", "Not found.", requestId);
  try {
    if (options.mutating && !isTrustedOrigin(request.headers.get("origin"), getEnv())) {
      return jsonError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.", requestId);
    }
    const db = getDb();
    const current = await getAuth().api.getSession({ headers: await nextHeaders() });
    if (!current) return jsonError(401, "UNAUTHENTICATED", "Sign in to continue.", requestId);
    const organizationId = (await options.organizationOf(db)) ?? NIL_UUID;
    let member: MemberContext;
    try {
      member = await requireMember(organizationId);
    } catch (error) {
      if (error instanceof MemberAccessError) {
        return error.status === 401 ? jsonError(401, "UNAUTHENTICATED", "Sign in to continue.", requestId) : error.status === 403 ? jsonError(403, "FORBIDDEN", "Access denied.", requestId) : jsonError(404, "NOT_FOUND", "Not found.", requestId);
      }
      throw error;
    }
    const decision = await checkAdminRateLimit(db, { secret: getEnv().RATE_LIMIT_HMAC_SECRET, staffUserId: member.userId, rule: options.rateLimit });
    if (decision.limited) {
      const response = jsonError(429, "RATE_LIMITED", "Too many requests. Please try again later.", requestId);
      response.headers.set("Retry-After", String(decision.retryAfterSeconds));
      return response;
    }
    return await run({ member, db, requestId, request });
  } catch (error) {
    if (error instanceof AdminError) return jsonError(error.status, error.code, error.message, requestId, error.fields);
    logEvent("error", "portal.creatives.unhandled", { requestId, event: "portal.creatives.unhandled", errorName: error instanceof Error ? error.name : "unknown" });
    return jsonError(500, "INTERNAL_ERROR", "Something went wrong. Please try again.", requestId);
  }
}

/** Organization of a booking, by id only. Unknown or malformed ids give null (the caller then sees the same 404 as a foreign booking). */
export async function organizationOfBooking(db: Database, bookingId: string): Promise<string | null> {
  if (!isUuid(bookingId)) return null;
  const [row] = await db.select({ organizationId: booking.organizationId }).from(booking).where(eq(booking.id, bookingId)).limit(1);
  return row?.organizationId ?? null;
}

export async function organizationOfAsset(db: Database, assetId: string): Promise<string | null> {
  if (!isUuid(assetId)) return null;
  const [row] = await db.select({ organizationId: fileAsset.organizationId }).from(fileAsset).where(eq(fileAsset.id, assetId)).limit(1);
  return row?.organizationId ?? null;
}

const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };

/**
 * The only way bytes leave the application. Content-Type comes from the verified type (never from the client), nosniff, private no-store,
 * a fixed generated filename, and a sandboxing CSP. attachment by default; inline only on request and only for the inspected JPEG and PNG types.
 */
export function assetResponse(served: ServedAsset, requestId: string, inline: boolean): Response {
  const disposition = inline ? "inline" : "attachment";
  return new Response(Buffer.from(served.bytes), {
    status: 200,
    headers: {
      "Content-Type": served.mime,
      "Content-Length": String(served.bytes.byteLength),
      "Content-Disposition": `${disposition}; filename="creative-${served.assetId}.${EXTENSION[served.mime] ?? "bin"}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Request-Id": requestId,
    },
  });
}
