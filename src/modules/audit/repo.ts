import "server-only";
import type { DbExecutor } from "@/db/client";
import { auditEvent } from "@/db/schema";

/** Metadata must be a safe allowlist of codes and ids. Never pass contact details or free text. */
export async function recordAuditEvent(
  tx: DbExecutor,
  event: { actorType: "USER" | "SYSTEM"; actorId?: string; entityType: string; entityId: string; action: string; metadata?: Record<string, string | number | boolean>; requestId?: string },
): Promise<void> {
  await tx.insert(auditEvent).values({
    actorType: event.actorType,
    actorId: event.actorId,
    entityType: event.entityType,
    entityId: event.entityId,
    action: event.action,
    metadata: event.metadata ?? {},
    requestId: event.requestId,
  });
}
