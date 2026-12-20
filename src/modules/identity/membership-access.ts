import "server-only";
import { and, eq } from "drizzle-orm";
import { headers as nextHeaders } from "next/headers";
import { getDb, type Database } from "@/db/client";
import { membership, organization, user } from "@/db/schema";
import { isUuid } from "@/modules/leads/query";
import { getAuth, type Auth } from "./auth";
import { can, evaluateMemberAccess, memberDenialStatus, type MemberAccessDecision, type MemberCapability, type MemberDenialReason } from "./membership-policy";

export type MemberAccessContext = Extract<MemberAccessDecision, { allowed: true }>["member"];

export interface MemberAccessDeps {
  auth: Auth;
  db: Database;
  now?: () => Date;
}

/**
 * Resolves advertiser portal access from request headers. Runs the full check on EVERY call, no caching:
 * the session (read from the database by Better Auth), user.email_verified, the caller's membership row,
 * its ACTIVE status and the organization lifecycle are all re-read. The organization id is only a
 * selector among the caller's own memberships (filtered in SQL by user id), never a source of authority.
 */
export async function resolveMemberAccess(requestHeaders: Headers, deps: MemberAccessDeps, organizationId?: string | null): Promise<MemberAccessDecision> {
  const now = (deps.now ?? (() => new Date()))();
  const current = await deps.auth.api.getSession({ headers: requestHeaders });
  if (!current) return evaluateMemberAccess({ session: null, user: null, memberships: [], now });

  const session = { userId: current.session.userId, expiresAt: new Date(current.session.expiresAt) };
  const [userRow] = await deps.db.select().from(user).where(eq(user.id, session.userId)).limit(1);
  const requested = organizationId === undefined || organizationId === null ? null : organizationId;
  // A malformed id cannot match anything: deny without querying with it.
  if (requested !== null && !isUuid(requested)) return evaluateMemberAccess({ session, user: userRow ?? null, memberships: [], requestedOrganizationId: requested, now });

  const rows = userRow
    ? await deps.db
        .select({
          membershipId: membership.id,
          organizationId: membership.organizationId,
          role: membership.role,
          status: membership.status,
          organizationLifecycle: organization.lifecycle,
        })
        .from(membership)
        .innerJoin(organization, eq(organization.id, membership.organizationId))
        .where(and(eq(membership.userId, userRow.id), requested ? eq(membership.organizationId, requested) : undefined))
    : [];
  return evaluateMemberAccess({ session, user: userRow ?? null, memberships: rows, requestedOrganizationId: requested, now });
}

export class MemberAccessError extends Error {
  readonly status: 401 | 403 | 404;
  constructor(readonly reason: MemberDenialReason) {
    super("Portal access denied.");
    this.name = "MemberAccessError";
    this.status = memberDenialStatus(reason);
  }
}

/** The caller is a member but the role lacks the capability. Always 403. */
export class CapabilityDeniedError extends Error {
  readonly status = 403 as const;
  constructor() {
    super("Portal capability denied.");
    this.name = "CapabilityDeniedError";
  }
}

/** Returns the current member decision. With no organization id the caller's first ACTIVE organization (by id) is used. */
export async function getCurrentMembership(organizationId?: string | null): Promise<MemberAccessDecision> {
  return resolveMemberAccess(await nextHeaders(), { auth: getAuth(), db: getDb() }, organizationId);
}

/**
 * Throws MemberAccessError unless the caller is a verified user with an ACTIVE membership in an ACTIVE
 * organization. Call at the top of every portal page, handler and service (after the flag check).
 * Staff status is irrelevant: a staff user without a membership is denied.
 */
export async function requireMember(organizationId?: string | null): Promise<MemberAccessContext> {
  const decision = await getCurrentMembership(organizationId);
  if (!decision.allowed) throw new MemberAccessError(decision.reason);
  return decision.member;
}

/** Like requireMember, and additionally requires a capability. A role lacking it gets 403. */
export async function requireMemberCapability(capability: MemberCapability, organizationId?: string | null): Promise<MemberAccessContext> {
  const member = await requireMember(organizationId);
  if (!can(member.role, capability)) throw new CapabilityDeniedError();
  return member;
}
