import "server-only";
import type { DbExecutor } from "@/db/client";
import { hmacHex } from "@/lib/client-source";
import { incrementRateWindow } from "@/modules/leads/repo";

export type AdminRateRule = { purpose: string; windowMs: number; max: number };

/** Generous bounds per staff user: they stop a runaway script or stolen session, not normal work. */
export const ADMIN_MUTATION_LIMIT: AdminRateRule = { purpose: "admin_mutation", windowMs: 60_000, max: 120 };
export const ADMIN_EXPORT_LIMIT: AdminRateRule = { purpose: "admin_export", windowMs: 60_000, max: 10 };

export type AdminRateDecision = { limited: false } | { limited: true; retryAfterSeconds: number };

/**
 * Counts one request against the rule for this staff user in the rate_limit_window table.
 * The key is an HMAC of the staff user id (never the raw id). Fixed windows, so the counter of one user
 * never affects another. When RATE_LIMIT_HMAC_SECRET is not set (local development and tests that do not
 * configure it) limiting is skipped and the request is allowed; the secret is required anyway whenever
 * public lead capture is enabled, so any environment that takes leads also limits admin traffic.
 */
export async function checkAdminRateLimit(
  db: DbExecutor,
  input: { secret: string | undefined; staffUserId: string; rule: AdminRateRule; now?: Date },
): Promise<AdminRateDecision> {
  if (!input.secret) return { limited: false };
  const at = input.now ?? new Date();
  const { rule } = input;
  const windowStart = new Date(Math.floor(at.getTime() / rule.windowMs) * rule.windowMs);
  const windowEnd = new Date(windowStart.getTime() + rule.windowMs);
  const count = await incrementRateWindow(db, {
    keyHmac: hmacHex(input.secret, "admin-rate", input.staffUserId),
    purpose: rule.purpose,
    windowStart,
    expiresAt: new Date(windowEnd.getTime() + 24 * 60 * 60 * 1000),
  });
  if (count <= rule.max) return { limited: false };
  return { limited: true, retryAfterSeconds: Math.max(1, Math.ceil((windowEnd.getTime() - at.getTime()) / 1000)) };
}
