import "server-only";
import { randomBytes } from "node:crypto";
import { getDb, type Database } from "@/db/client";
import { getEnv } from "@/lib/env";
import { logEvent } from "@/lib/logger";
import { guardStaffRoute, type StaffContext } from "@/modules/identity/access";
import { BodyTooLargeError, isTrustedOrigin, readBodyLimited } from "@/modules/leads/service";
import { AdminError } from "./errors";
import { ADMIN_EXPORT_LIMIT, ADMIN_MUTATION_LIMIT, checkAdminRateLimit } from "./rate-limit";

export const ADMIN_MAX_BODY_BYTES = 16 * 1024;

const baseHeaders = (requestId: string): Record<string, string> => ({
  "Cache-Control": "private, no-store",
  "X-Request-Id": requestId,
});

export const newRequestId = (): string => `req_${randomBytes(12).toString("hex")}`;

export function jsonOk(data: unknown, requestId: string, status = 200): Response {
  return Response.json({ data, requestId }, { status, headers: baseHeaders(requestId) });
}

export function jsonError(status: number, code: string, message: string, requestId: string, fields?: Record<string, string>): Response {
  return Response.json({ error: { code, message, ...(fields ? { fields } : {}) }, requestId }, { status, headers: baseHeaders(requestId) });
}

export type AdminRouteContext = { staff: StaffContext; db: Database; requestId: string; request: Request };

/**
 * Wraps an admin Route Handler: staff guard first (generic 401/403), trusted-origin check on
 * mutations, per-staff rate limit (mutations and exports), then the handler. Every response, including errors, is private and no-store.
 */
export async function adminRoute(
  request: Request,
  options: { mutating: boolean; rateLimit?: "export" },
  run: (ctx: AdminRouteContext) => Promise<Response>,
): Promise<Response> {
  const requestId = newRequestId();
  try {
    const guard = await guardStaffRoute();
    if ("response" in guard) {
      guard.response.headers.set("X-Request-Id", requestId);
      return guard.response;
    }
    if (options.mutating && !isTrustedOrigin(request.headers.get("origin"), getEnv())) {
      return jsonError(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.", requestId);
    }
    const rule = options.rateLimit === "export" ? ADMIN_EXPORT_LIMIT : options.mutating ? ADMIN_MUTATION_LIMIT : null;
    if (rule) {
      const decision = await checkAdminRateLimit(getDb(), { secret: getEnv().RATE_LIMIT_HMAC_SECRET, staffUserId: guard.staff.userId, rule });
      if (decision.limited) {
        const response = jsonError(429, "RATE_LIMITED", "Too many requests. Please try again later.", requestId);
        response.headers.set("Retry-After", String(decision.retryAfterSeconds));
        return response;
      }
    }
    return await run({ staff: guard.staff, db: getDb(), requestId, request });
  } catch (error) {
    if (error instanceof AdminError) return jsonError(error.status, error.code, error.message, requestId, error.fields);
    logEvent("error", "admin.unhandled", { requestId, event: "admin.unhandled", errorName: error instanceof Error ? error.name : "unknown" });
    return jsonError(500, "INTERNAL_ERROR", "Something went wrong. Please try again.", requestId);
  }
}

/** Reads a size-limited JSON body. Returns a ready error response when it cannot. */
export async function readJson(request: Request, requestId: string): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  let raw: string;
  try {
    raw = await readBodyLimited(request, ADMIN_MAX_BODY_BYTES);
  } catch (error) {
    return error instanceof BodyTooLargeError
      ? { ok: false, response: jsonError(413, "PAYLOAD_TOO_LARGE", `The request body must be at most ${ADMIN_MAX_BODY_BYTES} bytes.`, requestId) }
      : { ok: false, response: jsonError(400, "MALFORMED_JSON", "The request body could not be read.", requestId) };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, response: jsonError(400, "MALFORMED_JSON", "The request body is not valid JSON.", requestId) };
  }
}

export function validationError(fields: Record<string, string>, requestId: string): Response {
  return jsonError(422, "VALIDATION_ERROR", "Review the fields", requestId, fields);
}
