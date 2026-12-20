import "server-only";
import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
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

/** A PENDING item created this long ago and still unsent raises the operational alert (docs/05). */
export const PENDING_ALERT_MS = 30 * 60 * 1000;

export type OutboxCounts = { pending: number; processing: number; sent: number; failed: number; pendingOver30Min: number };

/** Counters for the overview. Counts only, no row content. */
export async function outboxCounts(db: Database, ctx: Ctx, now: Date = new Date()): Promise<OutboxCounts> {
  await assertActiveAdmin(db, ctx);
  const cutoff = new Date(now.getTime() - PENDING_ALERT_MS).toISOString();
  const [row] = await db
    .select({
      pending: sql<number>`(count(*) filter (where ${outbox.state} = 'PENDING'))::int`,
      processing: sql<number>`(count(*) filter (where ${outbox.state} = 'PROCESSING'))::int`,
      sent: sql<number>`(count(*) filter (where ${outbox.state} = 'SENT'))::int`,
      failed: sql<number>`(count(*) filter (where ${outbox.state} = 'FAILED'))::int`,
      over: sql<number>`(count(*) filter (where ${outbox.state} = 'PENDING' and ${outbox.createdAt} <= ${cutoff}::timestamptz))::int`,
    })
    .from(outbox);
  return {
    pending: row?.pending ?? 0,
    processing: row?.processing ?? 0,
    sent: row?.sent ?? 0,
    failed: row?.failed ?? 0,
    pendingOver30Min: row?.over ?? 0,
  };
}

export type LeadNotificationSummary = { failed: number; pending: number; sent: number };

/** Per-lead delivery summary for the leads list. Keyed by lead id; leads without rows are absent. */
export async function notificationSummaryForLeads(db: Database, ctx: Ctx, leadIds: string[]): Promise<Map<string, LeadNotificationSummary>> {
  await assertActiveAdmin(db, ctx);
  const map = new Map<string, LeadNotificationSummary>();
  if (leadIds.length === 0) return map;
  const rows = await db
    .select({ resourceId: outbox.resourceId, state: outbox.state, n: sql<number>`count(*)::int` })
    .from(outbox)
    .where(inArray(outbox.resourceId, leadIds))
    .groupBy(outbox.resourceId, outbox.state);
  for (const r of rows) {
    const entry = map.get(r.resourceId) ?? { failed: 0, pending: 0, sent: 0 };
    if (r.state === "FAILED") entry.failed += r.n;
    else if (r.state === "SENT") entry.sent += r.n;
    else entry.pending += r.n;
    map.set(r.resourceId, entry);
  }
  return map;
}

/** Adds `stuck` (PENDING and overdue by STUCK_PENDING_MS) to rows, i.e. the rows retryOutbox accepts besides FAILED. */
export function markStuck<T extends { state: string; nextAttemptAt: Date }>(rows: T[], now: Date = new Date()): (T & { stuck: boolean })[] {
  return rows.map((r) => ({ ...r, stuck: r.state === "PENDING" && r.nextAttemptAt.getTime() <= now.getTime() - STUCK_PENDING_MS }));
}
