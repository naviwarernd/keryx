import { and, asc, eq, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { session, staff } from "@/db/schema";
import { recordAuditEvent } from "@/modules/audit/repo";

export type RevocationErrorCode = "ACTOR_NOT_ACTIVE_ADMIN" | "LAST_ACTIVE_ADMIN";

export class RevocationError extends Error {
  constructor(readonly code: RevocationErrorCode) {
    super(code === "LAST_ACTIVE_ADMIN" ? "The last active ADMIN cannot be revoked." : "The actor is not an active ADMIN.");
    this.name = "RevocationError";
  }
}

/**
 * Revokes staff access: sets active=false and deletes every session of the user, in one transaction.
 * The next request fails the active check even if a cookie is still held. The staff row is kept for history.
 *
 * Authorization is verified here, inside the transaction: the actor must be an active ADMIN, and the
 * last active ADMIN can never be revoked. All active ADMIN rows are locked (FOR UPDATE, fixed order)
 * first, so concurrent revocations are serialized and cannot leave zero active ADMINs.
 */
export async function revokeStaff(
  db: Database,
  input: { userId: string; actorId: string; requestId?: string },
): Promise<{ revoked: boolean; sessionsDeleted: number }> {
  return db.transaction(async (tx) => {
    const admins = await tx
      .select({ userId: staff.userId })
      .from(staff)
      .where(and(eq(staff.role, "ADMIN"), eq(staff.active, true)))
      .orderBy(asc(staff.userId))
      .for("update");
    if (!admins.some((a) => a.userId === input.actorId)) throw new RevocationError("ACTOR_NOT_ACTIVE_ADMIN");
    if (admins.length === 1 && admins[0]?.userId === input.userId) throw new RevocationError("LAST_ACTIVE_ADMIN");

    const updated = await tx
      .update(staff)
      .set({ active: false, version: sql`${staff.version} + 1` })
      .where(eq(staff.userId, input.userId))
      .returning({ userId: staff.userId });
    const deleted = await tx.delete(session).where(eq(session.userId, input.userId)).returning({ id: session.id });
    if (updated.length > 0) {
      await recordAuditEvent(tx, {
        actorType: "USER",
        actorId: input.actorId,
        entityType: "staff",
        entityId: input.userId,
        action: "STAFF_REVOKED",
        metadata: { sessionsDeleted: deleted.length },
        requestId: input.requestId,
      });
    }
    return { revoked: updated.length > 0, sessionsDeleted: deleted.length };
  });
}
