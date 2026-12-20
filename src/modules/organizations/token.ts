import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Invitation token helpers. Pure and dependency free so they are unit tested without a database.
 * The token is 32 random bytes (256 bits). Only its SHA-256 hex digest is stored (invitation.nonce_hash):
 * a high entropy random value does not need a slow or keyed hash, and the database never sees the token.
 */

export const INVITATION_TTL_MS = 72 * 60 * 60 * 1000;
export const INVITATION_TOKEN_BYTES = 32;
/** base64url of 32 bytes is exactly 43 characters. Anything else cannot be a token we issued. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

export function generateInvitationToken(): string {
  return randomBytes(INVITATION_TOKEN_BYTES).toString("base64url");
}

export const isWellFormedToken = (token: unknown): token is string => typeof token === "string" && TOKEN_FORMAT.test(token);

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Constant time comparison of two hex digests. Different lengths never match. */
export function hashesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export function invitationExpiry(now: Date): Date {
  return new Date(now.getTime() + INVITATION_TTL_MS);
}

/**
 * A revoked invitation is stored by moving expires_at to created_at + 1 microsecond (no schema change:
 * consumed_at/consumed_by are a pair that must name a user, and a revocation has none). The normal TTL is
 * days, so a lifetime under one millisecond is an unambiguous revoked marker.
 */
export const REVOKED_LIFETIME_MS = 1;

export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export function invitationStatus(row: { createdAt: Date; expiresAt: Date; consumedAt: Date | null }, now: Date): InvitationStatus {
  if (row.consumedAt) return "ACCEPTED";
  if (row.expiresAt.getTime() - row.createdAt.getTime() < REVOKED_LIFETIME_MS) return "REVOKED";
  return row.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : "PENDING";
}
