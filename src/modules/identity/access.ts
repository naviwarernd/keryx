import "server-only";
import { eq } from "drizzle-orm";
import { headers as nextHeaders } from "next/headers";
import { getDb, type Database } from "@/db/client";
import { staff, user } from "@/db/schema";
import { getAuth, type Auth } from "./auth";
import { denialStatus, evaluateStaffAccess, type StaffAccessDecision, type StaffDenialReason } from "./policy";

export type StaffContext = Extract<StaffAccessDecision, { allowed: true }>;

export interface AccessDeps {
  auth: Auth;
  db: Database;
  now?: () => Date;
}

/**
 * Resolves staff access from request headers. Runs the full check on EVERY call, with no caching:
 * session (read from the database by Better Auth), user.email_verified, staff row, active flag and
 * ADMIN role are all re-read, so revocation applies on the very next request.
 */
export async function resolveStaffAccess(requestHeaders: Headers, deps: AccessDeps): Promise<StaffAccessDecision> {
  const now = (deps.now ?? (() => new Date()))();
  const current = await deps.auth.api.getSession({ headers: requestHeaders });
  if (!current) return evaluateStaffAccess({ session: null, user: null, staff: null, now });

  const session = { userId: current.session.userId, expiresAt: new Date(current.session.expiresAt) };
  const [userRow] = await deps.db.select().from(user).where(eq(user.id, session.userId)).limit(1);
  const [staffRow] = userRow ? await deps.db.select().from(staff).where(eq(staff.userId, userRow.id)).limit(1) : [];
  return evaluateStaffAccess({ session, user: userRow ?? null, staff: staffRow ?? null, now });
}

export class StaffAccessError extends Error {
  readonly status: 401 | 403;
  constructor(readonly reason: StaffDenialReason) {
    super("Staff access denied.");
    this.name = "StaffAccessError";
    this.status = denialStatus(reason);
  }
}

/** Returns the current staff member or the denial decision. For pages that redirect on denial. */
export async function getCurrentStaff(): Promise<StaffAccessDecision> {
  return resolveStaffAccess(await nextHeaders(), { auth: getAuth(), db: getDb() });
}

/** Throws StaffAccessError unless the caller is an active, verified ADMIN. Call at the top of every private page, handler and service. */
export async function requireStaff(): Promise<StaffContext> {
  const decision = await getCurrentStaff();
  if (!decision.allowed) throw new StaffAccessError(decision.reason);
  return decision;
}

/**
 * For Route Handlers: returns the staff context, or a ready 401/403 response with a generic body
 * (the denial reason is not disclosed) and `Cache-Control: private, no-store`.
 */
export async function guardStaffRoute(): Promise<{ staff: StaffContext } | { response: Response }> {
  try {
    return { staff: await requireStaff() };
  } catch (error) {
    if (error instanceof StaffAccessError) {
      return {
        response: Response.json(
          { error: { code: error.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN" } },
          { status: error.status, headers: { "Cache-Control": "private, no-store" } },
        ),
      };
    }
    throw error;
  }
}
