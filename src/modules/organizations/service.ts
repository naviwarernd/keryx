import "server-only";
import { and, asc, desc, eq, exists, gt, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { invitation, membership, organization, session, staff, user } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { PortalError } from "./errors";
import { acceptSchema, inviteSchema, organizationCreateSchema, revokeMembershipSchema, zodFields } from "./schema";
import { generateInvitationToken, hashesMatch, hashInvitationToken, invitationExpiry, invitationStatus, isWellFormedToken, normalizeEmail } from "./token";
import type { InvitationView, IssuedInvitation } from "./types";

/**
 * Organizations, invitations and memberships (Release B2). Staff operations re-check an active, verified
 * ADMIN inside the transaction and write an audit event in the same transaction. Audit metadata is an
 * allowlist of ids and codes: never an email address, a token or a hash.
 */

type Ctx = Pick<StaffContext, "userId">;
export type OrganizationDeps = { now?: () => Date };

const STALE = "This record changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const orgNotFound = () => new AdminError("NOT_FOUND", "Organization not found.");

// ---------------------------------------------------------------- organizations (staff)

export async function createOrganization(db: Database, ctx: Ctx, input: unknown, requestId?: string) {
  const parsed = organizationCreateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [row] = await tx
      .insert(organization)
      .values({ displayName: parsed.data.displayName, billingName: parsed.data.billingName ?? null, billingContact: parsed.data.billingContact ?? null })
      .returning();
    if (!row) throw new Error("organization insert returned no row");
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "organization", entityId: row.id, action: "ORGANIZATION_CREATED", metadata: { version: row.version }, requestId });
    return row;
  });
}

export async function listOrganizations(db: Database, ctx: Ctx) {
  await assertActiveAdmin(db, ctx);
  return db.select().from(organization).orderBy(asc(organization.displayName), asc(organization.id));
}

export async function getOrganization(db: Database, ctx: Ctx, id: string, deps: OrganizationDeps = {}) {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw orgNotFound();
  const [org] = await db.select().from(organization).where(eq(organization.id, id)).limit(1);
  if (!org) throw orgNotFound();
  const members = await db
    .select({ userId: membership.userId, email: user.email, name: user.name, role: membership.role, status: membership.status, version: membership.version, createdAt: membership.createdAt })
    .from(membership)
    .innerJoin(user, eq(user.id, membership.userId))
    .where(eq(membership.organizationId, id))
    .orderBy(asc(membership.createdAt), asc(membership.id));
  const rows = await db.select().from(invitation).where(eq(invitation.organizationId, id)).orderBy(desc(invitation.createdAt), asc(invitation.id));
  const now = (deps.now ?? (() => new Date()))();
  const invitations: InvitationView[] = rows.map((r) => ({
    id: r.id,
    intendedVerifiedEmail: r.intendedVerifiedEmail,
    role: r.role,
    status: invitationStatus(r, now),
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
  }));
  return { organization: org, members, invitations };
}

// ---------------------------------------------------------------- invitations (staff)

/**
 * Issues a single-use invitation. The raw token is returned ONCE to the calling staff member for manual
 * delivery; only its SHA-256 digest is stored. No email is sent.
 */
export async function inviteMember(db: Database, ctx: Ctx, organizationId: string, input: unknown, requestId?: string, deps: OrganizationDeps = {}): Promise<IssuedInvitation> {
  const parsed = inviteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(organizationId)) throw orgNotFound();
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const now = (deps.now ?? (() => new Date()))();
  const token = generateInvitationToken();
  const expiresAt = invitationExpiry(now);
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [org] = await tx.select({ id: organization.id, lifecycle: organization.lifecycle }).from(organization).where(eq(organization.id, organizationId)).for("share").limit(1);
    if (!org) throw orgNotFound();
    if (org.lifecycle !== "ACTIVE") throw new AdminError("INVALID_TRANSITION", "Only an active organization can receive invitations.");
    const [row] = await tx
      .insert(invitation)
      .values({ organizationId, intendedVerifiedEmail: normalizeEmail(parsed.data.email), role: parsed.data.role, nonceHash: hashInvitationToken(token), expiresAt, invitedBy: ctx.userId })
      .returning({ id: invitation.id });
    if (!row) throw new Error("invitation insert returned no row");
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "invitation", entityId: row.id, action: "INVITATION_CREATED", metadata: { organizationId, role: parsed.data.role }, requestId });
    return { invitationId: row.id, token, expiresAt };
  });
}

/** Revokes a pending invitation (see token.ts for the representation). Used, expired-and-revoked and unknown ids fail. */
export async function revokeInvitation(db: Database, ctx: Ctx, organizationId: string, invitationId: string, requestId?: string): Promise<{ id: string }> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(organizationId) || !isUuid(invitationId)) throw new AdminError("NOT_FOUND", "Invitation not found.");
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [row] = await tx
      .select()
      .from(invitation)
      .where(and(eq(invitation.id, invitationId), eq(invitation.organizationId, organizationId)))
      .for("update")
      .limit(1);
    if (!row) throw new AdminError("NOT_FOUND", "Invitation not found.");
    if (row.consumedAt) throw new AdminError("INVALID_TRANSITION", "This invitation was already accepted.");
    if (invitationStatus(row, new Date(0)) === "REVOKED") throw new AdminError("INVALID_TRANSITION", "This invitation is already revoked.");
    await tx.update(invitation).set({ expiresAt: sql`${invitation.createdAt} + interval '1 microsecond'` }).where(eq(invitation.id, row.id));
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "invitation", entityId: row.id, action: "INVITATION_REVOKED", metadata: { organizationId }, requestId });
    return { id: row.id };
  });
}

// ---------------------------------------------------------------- memberships (staff)

/**
 * Revokes a membership (status REVOKED, version check). The user's sessions are deleted only when nothing
 * else needs them: no other ACTIVE membership and no active staff row. Otherwise they stay signed in,
 * and access to this organization still ends on the next request because every portal call re-reads the row.
 */
export async function revokeMembership(db: Database, ctx: Ctx, organizationId: string, userId: string, input: unknown, requestId?: string): Promise<{ userId: string; version: number; sessionsDeleted: number }> {
  const parsed = revokeMembershipSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(organizationId) || typeof userId !== "string" || userId.length === 0 || userId.length > 200) throw new AdminError("NOT_FOUND", "Member not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [current] = await tx
      .select()
      .from(membership)
      .where(and(eq(membership.organizationId, organizationId), eq(membership.userId, userId)))
      .for("update")
      .limit(1);
    if (!current) throw new AdminError("NOT_FOUND", "Member not found.");
    if (current.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (current.status === "REVOKED") throw new AdminError("INVALID_TRANSITION", "This membership is already revoked.");
    const [updated] = await tx
      .update(membership)
      .set({ status: "REVOKED", updatedAt: sql`now()`, version: sql`${membership.version} + 1` })
      .where(eq(membership.id, current.id))
      .returning({ version: membership.version });
    const [otherActive] = await tx
      .select({ id: membership.id })
      .from(membership)
      .where(and(eq(membership.userId, userId), eq(membership.status, "ACTIVE"), ne(membership.id, current.id)))
      .limit(1);
    const [activeStaff] = await tx.select({ userId: staff.userId }).from(staff).where(and(eq(staff.userId, userId), eq(staff.active, true))).limit(1);
    const deleted = otherActive || activeStaff ? [] : await tx.delete(session).where(eq(session.userId, userId)).returning({ id: session.id });
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "membership",
      entityId: current.id,
      action: "MEMBERSHIP_REVOKED",
      metadata: { organizationId, sessionsDeleted: deleted.length },
      requestId,
    });
    return { userId, version: updated!.version, sessionsDeleted: deleted.length };
  });
}

// ---------------------------------------------------------------- acceptance (the invited user)

/**
 * Consumes an invitation for the signed-in user. Every failure (malformed, unknown, expired, used, revoked,
 * wrong verified email, inactive organization) is the same PortalError("INVITATION_INVALID"), so the response
 * does not reveal which invitations exist.
 *
 * The single UPDATE ... WHERE consumed_at IS NULL ... RETURNING is the concurrency guard: two simultaneous
 * accepts serialize on the row lock and exactly one sees the row still unconsumed. The email and
 * organization conditions are part of that statement, so a wrong user cannot burn someone else's invitation.
 * An existing REVOKED membership for the same user is reactivated with the invited role (a fresh invitation
 * is an explicit staff decision to restore access); an existing ACTIVE one only has its role set to the invited role.
 */
export async function acceptInvitation(db: Database, actor: { userId: string }, input: unknown, requestId?: string): Promise<{ organizationId: string; role: string }> {
  const parsed = acceptSchema.safeParse(input);
  if (!parsed.success || !isWellFormedToken(parsed.data.token)) throw new PortalError("INVITATION_INVALID");
  const hash = hashInvitationToken(parsed.data.token);
  return db.transaction(async (tx) => {
    const [account] = await tx.select({ id: user.id, email: user.email, emailVerified: user.emailVerified }).from(user).where(eq(user.id, actor.userId)).limit(1);
    if (!account) throw new PortalError("UNAUTHENTICATED");
    if (account.emailVerified !== true) throw new PortalError("FORBIDDEN");

    const [consumed] = await tx
      .update(invitation)
      .set({ consumedAt: sql`now()`, consumedBy: account.id })
      .where(
        and(
          eq(invitation.nonceHash, hash),
          isNull(invitation.consumedAt),
          gt(invitation.expiresAt, sql`now()`),
          eq(invitation.intendedVerifiedEmail, normalizeEmail(account.email)),
          exists(tx.select({ one: sql`1` }).from(organization).where(and(eq(organization.id, invitation.organizationId), eq(organization.lifecycle, "ACTIVE")))),
        ),
      )
      .returning({ id: invitation.id, organizationId: invitation.organizationId, role: invitation.role, nonceHash: invitation.nonceHash });
    if (!consumed || !hashesMatch(consumed.nonceHash, hash)) throw new PortalError("INVITATION_INVALID");

    const [existing] = await tx.select({ id: membership.id, status: membership.status }).from(membership).where(and(eq(membership.organizationId, consumed.organizationId), eq(membership.userId, account.id))).for("update").limit(1);
    let membershipId: string;
    if (existing) {
      await tx.update(membership).set({ status: "ACTIVE", role: consumed.role, updatedAt: sql`now()`, version: sql`${membership.version} + 1` }).where(eq(membership.id, existing.id));
      membershipId = existing.id;
    } else {
      const [created] = await tx.insert(membership).values({ organizationId: consumed.organizationId, userId: account.id, role: consumed.role, status: "ACTIVE" }).returning({ id: membership.id });
      membershipId = created!.id;
    }
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: account.id,
      entityType: "membership",
      entityId: membershipId,
      action: "INVITATION_ACCEPTED",
      metadata: { organizationId: consumed.organizationId, invitationId: consumed.id, role: consumed.role, reactivated: existing?.status === "REVOKED" },
      requestId,
    });
    return { organizationId: consumed.organizationId, role: consumed.role };
  });
}
