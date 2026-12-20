import "server-only";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import type { Database } from "@/db/client";
import { outbox, OUTBOX_STATES } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { clampLimit, encodeCursor, isUuid, type Cursor } from "@/modules/leads/query";

type Ctx = Pick<StaffContext, "userId">;
export type OutboxState = (typeof OUTBOX_STATES)[number];

/** A PENDING item whose next attempt is this far in the past is considered stuck and may be re-queued. */
export const STUCK_PENDING_MS = 15 * 60 * 1000;

const TS_TEXT = sql<string>`to_char(${outbox.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export async function listOutbox(
  db: Database,
  ctx: Ctx,
  query: { state?: OutboxState; cursor?: Cursor | null; limit?: number },
) {
  await assertActiveAdmin(db, ctx);
  const limit = clampLimit(query.limit);
  const where: SQL[] = [];
  if (query.state) where.push(eq(outbox.state, query.state));
  if (query.cursor) where.push(sql`(${outbox.createdAt}, ${outbox.id}) < (${query.cursor.ts}::timestamptz, ${query.cursor.id}::uuid)`);
  const rows = await db
    .select({
      id: outbox.id,
      kind: outbox.kind,
      resourceId: outbox.resourceId,
      recipientType: outbox.recipientType,
      state: outbox.state,
      attemptCount: outbox.attemptCount,
      nextAttemptAt: outbox.nextAttemptAt,
      lastErrorCode: outbox.lastErrorCode,
      createdAt: outbox.createdAt,
      cursorTs: TS_TEXT,
    })
    .from(outbox)
    .where(and(...where))
    .orderBy(desc(outbox.createdAt), desc(outbox.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(({ cursorTs, ...item }) => {
      void cursorTs;
      return item;
    }),
    nextCursor: rows.length > limit && last ? encodeCursor({ ts: last.cursorTs, id: last.id }) : null,
  };
}

/**
 * Re-queues a FAILED or stuck PENDING item whose lease is absent or expired. A live lease is never
 * cleared, so a retry cannot race a worker that is mid-send. attempt_count is reset to 0 so a manually
 * retried dead letter gets a full retry budget again (the provider idempotency key stays the same,
 * so a repeat send is still deduplicated). Never sends: delivery belongs to the notifications worker.
 */
export async function retryOutbox(db: Database, ctx: Ctx, id: string, requestId?: string, now: Date = new Date()) {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Notification not found.");
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [row] = await tx.select().from(outbox).where(eq(outbox.id, id)).for("update").limit(1);
    if (!row) throw new AdminError("NOT_FOUND", "Notification not found.");
    const stuck = row.state === "PENDING" && row.nextAttemptAt.getTime() <= now.getTime() - STUCK_PENDING_MS;
    const leaseLive = row.leaseUntil !== null && row.leaseUntil.getTime() > now.getTime();
    if ((row.state !== "FAILED" && !stuck) || leaseLive) {
      throw new AdminError("NOT_RETRYABLE", "Only failed or stuck notifications can be retried.");
    }
    const [updated] = await tx
      .update(outbox)
      .set({ state: "PENDING", nextAttemptAt: now, leaseUntil: null, attemptCount: 0, updatedAt: now })
      .where(and(eq(outbox.id, id), eq(outbox.state, row.state)))
      .returning({ id: outbox.id, state: outbox.state, nextAttemptAt: outbox.nextAttemptAt });
    if (!updated) throw new AdminError("NOT_RETRYABLE", "Only failed or stuck notifications can be retried.");
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "outbox",
      entityId: id,
      action: "OUTBOX_RETRY_QUEUED",
      metadata: { fromState: row.state, kind: row.kind, attemptCount: row.attemptCount },
      requestId,
    });
    return updated;
  });
}

/** Resource (lead) id of an outbox row, or null when it does not exist. Used to scope a retry to the page it came from. */
export async function outboxResourceId(db: Database, id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ resourceId: outbox.resourceId }).from(outbox).where(eq(outbox.id, id)).limit(1);
  return row?.resourceId ?? null;
}
