import { describe, expect, it } from "vitest";
import { acceptSchema, inviteSchema } from "./schema";
import { PortalError } from "./errors";
import {
  generateInvitationToken,
  hashesMatch,
  hashInvitationToken,
  INVITATION_TTL_MS,
  invitationExpiry,
  invitationStatus,
  isWellFormedToken,
  normalizeEmail,
} from "./token";

describe("invitation token", () => {
  it("generates 32 random bytes as 43 base64url characters, never repeating", () => {
    const tokens = new Set(Array.from({ length: 50 }, generateInvitationToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(token, "base64url")).toHaveLength(32);
      expect(isWellFormedToken(token)).toBe(true);
    }
  });

  it("hashes to SHA-256 hex that differs from the token and is stable", () => {
    const token = generateInvitationToken();
    const hash = hashInvitationToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashInvitationToken(token));
    expect(hash).not.toContain(token);
    expect(hashInvitationToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("rejects malformed tokens", () => {
    for (const bad of ["", "short", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}!`, 5, null, undefined]) expect(isWellFormedToken(bad)).toBe(false);
  });

  it("compares hashes in constant time and never matches different lengths", () => {
    const a = hashInvitationToken("one");
    expect(hashesMatch(a, a)).toBe(true);
    expect(hashesMatch(a, hashInvitationToken("two"))).toBe(false);
    expect(hashesMatch(a, a.slice(1))).toBe(false);
  });
});

describe("expiry and status", () => {
  const created = new Date("2031-01-01T00:00:00Z");
  it("expires after the short TTL", () => {
    expect(INVITATION_TTL_MS).toBeLessThanOrEqual(7 * 24 * 60 * 60 * 1000);
    expect(invitationExpiry(created).getTime() - created.getTime()).toBe(INVITATION_TTL_MS);
  });
  it("derives PENDING, EXPIRED, ACCEPTED and REVOKED", () => {
    const expiresAt = invitationExpiry(created);
    expect(invitationStatus({ createdAt: created, expiresAt, consumedAt: null }, new Date(created.getTime() + 1000))).toBe("PENDING");
    expect(invitationStatus({ createdAt: created, expiresAt, consumedAt: null }, expiresAt)).toBe("EXPIRED");
    expect(invitationStatus({ createdAt: created, expiresAt, consumedAt: created }, created)).toBe("ACCEPTED");
    expect(invitationStatus({ createdAt: created, expiresAt: new Date(created.getTime()), consumedAt: null }, created)).toBe("REVOKED");
  });
});

describe("input handling", () => {
  it("normalizes emails to lowercase and trims", () => {
    expect(normalizeEmail("  Ama@Example.TEST ")).toBe("ama@example.test");
    expect(inviteSchema.parse({ email: "  Ama@Example.TEST ", role: "ADVERTISER_VIEWER" }).email).toBe("ama@example.test");
  });
  it("rejects bad emails, unknown roles and extra fields", () => {
    expect(inviteSchema.safeParse({ email: "nope", role: "ADVERTISER_VIEWER" }).success).toBe(false);
    expect(inviteSchema.safeParse({ email: "a@example.test", role: "ADMIN" }).success).toBe(false);
    expect(inviteSchema.safeParse({ email: "a@example.test", role: "ADVERTISER_ADMIN", extra: 1 }).success).toBe(false);
    expect(acceptSchema.safeParse({}).success).toBe(false);
  });
  it("maps every invitation failure to one status and one message", () => {
    const err = new PortalError("INVITATION_INVALID");
    expect(err.status).toBe(404);
    expect(err.message).toBe("This invitation is not valid.");
    expect(new PortalError("NOT_FOUND").status).toBe(404);
    expect(new PortalError("UNAUTHENTICATED").status).toBe(401);
    expect(new PortalError("FORBIDDEN").status).toBe(403);
  });
});
