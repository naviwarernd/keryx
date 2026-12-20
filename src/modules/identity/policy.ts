/**
 * Pure staff access policy. No I/O: callers load the facts from the database on every request and
 * this function decides. Release A allows ADMIN only. Nothing here looks at email domains.
 */

export const ALLOWED_STAFF_ROLES = ["ADMIN"] as const;

export type StaffDenialReason =
  | "NO_SESSION"
  | "SESSION_EXPIRED"
  | "USER_MISSING"
  | "EMAIL_UNVERIFIED"
  | "NOT_STAFF"
  | "STAFF_INACTIVE"
  | "ROLE_NOT_ALLOWED";

export interface StaffAccessFacts {
  session: { userId: string; expiresAt: Date } | null;
  user: { id: string; email: string; name: string; emailVerified: boolean } | null;
  staff: { userId: string; role: string; active: boolean } | null;
  now: Date;
}

export type StaffAccessDecision =
  | { allowed: true; userId: string; email: string; name: string; role: "ADMIN" }
  | { allowed: false; reason: StaffDenialReason };

const deny = (reason: StaffDenialReason): StaffAccessDecision => ({ allowed: false, reason });

export function evaluateStaffAccess(facts: StaffAccessFacts): StaffAccessDecision {
  const { session, user, staff, now } = facts;
  if (!session) return deny("NO_SESSION");
  if (session.expiresAt.getTime() <= now.getTime()) return deny("SESSION_EXPIRED");
  if (!user || user.id !== session.userId) return deny("USER_MISSING");
  if (user.emailVerified !== true) return deny("EMAIL_UNVERIFIED");
  if (!staff || staff.userId !== user.id) return deny("NOT_STAFF");
  if (staff.active !== true) return deny("STAFF_INACTIVE");
  if (!(ALLOWED_STAFF_ROLES as readonly string[]).includes(staff.role)) return deny("ROLE_NOT_ALLOWED");
  return { allowed: true, userId: user.id, email: user.email, name: user.name, role: "ADMIN" };
}

/** Maps a denial to an HTTP status: 401 when not signed in, 403 otherwise. Reasons are never sent to clients. */
export function denialStatus(reason: StaffDenialReason): 401 | 403 {
  return reason === "NO_SESSION" || reason === "SESSION_EXPIRED" ? 401 : 403;
}
