import { eq, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { session, staff } from "@/db/schema";
import { recordAuditEvent } from "@/modules/audit/repo";

/**
 * Revokes staff access: sets active=false and deletes every session of the user, in one transaction.
 * The next request fails the active check even if a cookie is still held. The staff row is kept for history.
 */
export async function revokeStaff(
  db: Database,
  input: { userId: string; actorId: string; requestId?: string },
): Promise<{ revoked: boolean; sessionsDeleted: number }> {
  return db.transaction(async (tx) => {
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
