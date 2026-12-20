import "server-only";
import type { DbExecutor } from "@/db/client";
import { outbox } from "@/db/schema";

/**
 * Minimum outbox enqueue. Stores references only. Sending is a later task and never happens
 * inside the caller's transaction. Returns false when the event key already exists.
 */
export async function enqueueOutbox(
  tx: DbExecutor,
  item: { eventKey: string; kind: string; resourceId: string; recipientType: string },
): Promise<boolean> {
  const rows = await tx.insert(outbox).values(item).onConflictDoNothing({ target: outbox.eventKey }).returning({ id: outbox.id });
  return rows.length === 1;
}
