/**
 * Pure advertiser portal access policy. No I/O: the loader reads the facts from the database on every
 * request and this function decides. It is separate from the staff policy (policy.ts): staff is not
 * automatically a member, and a member is never staff. Nothing here looks at email domains.
 */

export type MemberRole = "ADVERTISER_ADMIN" | "ADVERTISER_VIEWER";

export type MemberDenialReason = "NO_SESSION" | "SESSION_EXPIRED" | "USER_MISSING" | "EMAIL_UNVERIFIED" | "NOT_FOUND";

export interface MembershipFact {
  membershipId: string;
  organizationId: string;
  role: string;
  status: string;
  organizationLifecycle: string;
}

export interface MemberAccessFacts {
  session: { userId: string; expiresAt: Date } | null;
  user: { id: string; email: string; emailVerified: boolean } | null;
  /** The caller's own membership rows (any status). Never rows of other users. */
  memberships: MembershipFact[];
  /** Organization id taken from the URL or body. It is a claim, never trusted: it only selects among the caller's memberships. */
  requestedOrganizationId?: string | null;
  now: Date;
}

export type MemberContext = {
  userId: string;
  email: string;
  organizationId: string;
  membershipId: string;
  role: MemberRole;
};

export type MemberAccessDecision = { allowed: true; member: MemberContext } | { allowed: false; reason: MemberDenialReason };

const deny = (reason: MemberDenialReason): MemberAccessDecision => ({ allowed: false, reason });
const isRole = (role: string): role is MemberRole => role === "ADVERTISER_ADMIN" || role === "ADVERTISER_VIEWER";

export function evaluateMemberAccess(facts: MemberAccessFacts): MemberAccessDecision {
  const { session, user, now } = facts;
  if (!session) return deny("NO_SESSION");
  if (session.expiresAt.getTime() <= now.getTime()) return deny("SESSION_EXPIRED");
  if (!user || user.id !== session.userId) return deny("USER_MISSING");
  if (user.emailVerified !== true) return deny("EMAIL_UNVERIFIED");

  const usable = facts.memberships.filter((m) => m.status === "ACTIVE" && m.organizationLifecycle === "ACTIVE" && isRole(m.role));
  const requested = facts.requestedOrganizationId;
  // A foreign, unknown, revoked or inactive organization all look the same: not found.
  const chosen = requested ? usable.find((m) => m.organizationId === requested) : [...usable].sort((a, b) => a.organizationId.localeCompare(b.organizationId))[0];
  if (!chosen) return deny("NOT_FOUND");
  return {
    allowed: true,
    member: { userId: user.id, email: user.email, organizationId: chosen.organizationId, membershipId: chosen.membershipId, role: chosen.role as MemberRole },
  };
}

/** 401 when not signed in, 403 for an unverified email, 404 otherwise (uniform for foreign and unknown organizations). */
export function memberDenialStatus(reason: MemberDenialReason): 401 | 403 | 404 {
  if (reason === "NO_SESSION" || reason === "SESSION_EXPIRED") return 401;
  if (reason === "EMAIL_UNVERIFIED" || reason === "USER_MISSING") return 403;
  return 404;
}

/** Capabilities are checked by pure functions. They only describe what a role may do; no endpoint exists for them yet. */
export const MEMBER_CAPABILITIES = ["VIEW_ORGANIZATION", "VIEW_BOOKINGS", "UPLOAD_CREATIVE", "REQUEST_RENEWAL"] as const;
export type MemberCapability = (typeof MEMBER_CAPABILITIES)[number];

const ADMIN_ONLY: readonly MemberCapability[] = ["UPLOAD_CREATIVE", "REQUEST_RENEWAL"];

export function can(role: string, capability: MemberCapability): boolean {
  if (role === "ADVERTISER_ADMIN") return true;
  if (role === "ADVERTISER_VIEWER") return !ADMIN_ONLY.includes(capability);
  return false;
}
