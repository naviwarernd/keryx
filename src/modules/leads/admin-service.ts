import "server-only";
import { and, desc, eq, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { Database } from "@/db/client";
import { auditEvent, lead, leadNote, outbox, staff, user } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { leadNoteSchema, leadUpdateSchema, zodFields } from "./admin-schema";
import { LEAD_STATES } from "./constants";
import { toCsv } from "./csv";
import {
  encodeCursor,
  escapeLike,
  EXPORT_MAX_ROWS,
  isUuid,
  type Cursor,
  type LeadFilters,
  type LeadListQuery,
} from "./query";
import { renewalLinkOfLead } from "@/modules/renewals/service";
import { checkTransition, type LeadState } from "./transitions";

type Ctx = Pick<StaffContext, "userId">;

const OPEN_STATES = ["NEW", "CONTACTED", "QUALIFIED"] as const;
const TS_TEXT = sql<string>`to_char(${lead.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const listColumns = {
  id: lead.id,
  reference: lead.reference,
  type: lead.type,
  state: lead.state,
  name: lead.name,
  organization: lead.organization,
  productInterest: lead.productInterest,
  area: lead.area,
  assignedStaffId: lead.assignedStaffId,
  followUpAt: lead.followUpAt,
  createdAt: lead.createdAt,
  version: lead.version,
  cursorTs: TS_TEXT,
};

function filterConditions(filters: LeadFilters, ctx: Ctx): SQL[] {
  const where: SQL[] = [];
  if (filters.type) where.push(eq(lead.type, filters.type));
  if (filters.state) where.push(eq(lead.state, filters.state));
  else if (filters.unreadNew) where.push(eq(lead.state, "NEW"));
  if (filters.assigned === "me") where.push(eq(lead.assignedStaffId, ctx.userId));
  else if (filters.assigned === "unassigned") where.push(sql`${lead.assignedStaffId} is null`);
  else if (filters.assigned) where.push(eq(lead.assignedStaffId, filters.assigned));
  if (filters.q) {
    const pattern = `%${escapeLike(filters.q)}%`;
    const like = (column: SQL | AnyColumn) => sql`${column} ilike ${pattern} escape '\\'`;
    where.push(
      sql`(${like(lead.name)} or ${like(lead.organization)} or ${like(lead.reference)} or ${like(lead.normalizedEmail)})`,
    );
  }
  return where;
}

function cursorCondition(cursor: Cursor | null): SQL[] {
  return cursor ? [sql`(${lead.createdAt}, ${lead.id}) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)`] : [];
}

const stripCursor = <T extends { cursorTs: string }>({ cursorTs, ...item }: T): Omit<T, "cursorTs"> => {
  void cursorTs;
  return item;
};

export type LeadListItem = Omit<Awaited<ReturnType<typeof selectPage>>[number], "cursorTs">;

async function selectPage(db: Pick<Database, "select">, ctx: Ctx, filters: LeadFilters, cursor: Cursor | null, limit: number) {
  return db
    .select(listColumns)
    .from(lead)
    .where(and(...filterConditions(filters, ctx), ...cursorCondition(cursor)))
    .orderBy(desc(lead.createdAt), desc(lead.id))
    .limit(limit);
}

export async function listLeads(
  db: Database,
  ctx: Ctx,
  query: LeadListQuery,
): Promise<{ items: LeadListItem[]; nextCursor: string | null }> {
  await assertActiveAdmin(db, ctx);
  const rows = await selectPage(db, ctx, query.filters, query.cursor, query.limit + 1);
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > query.limit && last ? encodeCursor({ ts: last.cursorTs, id: last.id }) : null;
  return { items: page.map(stripCursor), nextCursor };
}

/** Number of leads matching the filters (same scope as the export), used to warn when an export is capped. */
export async function countMatchingLeads(db: Database, ctx: Ctx, filters: LeadFilters): Promise<number> {
  await assertActiveAdmin(db, ctx);
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(lead).where(and(...filterConditions(filters, ctx)));
  return row?.n ?? 0;
}

export type OverviewCounts = {
  total: number;
  byState: Record<LeadState, number>;
  created: { today: number; last7Days: number; last30Days: number };
  followUps: { overdue: number; next7Days: number };
  unassignedOpen: number;
};

export async function overviewCounts(db: Database, ctx: Ctx, now: Date = new Date()): Promise<OverviewCounts> {
  await assertActiveAdmin(db, ctx);
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const week = new Date(now.getTime() + 7 * 86_400_000);
  const openList = sql.join(OPEN_STATES.map((s) => sql`${s}`), sql`, `);
  const [totals] = await db
    .select({
      total: sql<number>`count(*)::int`,
      today: sql<number>`(count(*) filter (where ${lead.createdAt} >= ${dayStart.toISOString()}::timestamptz))::int`,
      last7: sql<number>`(count(*) filter (where ${lead.createdAt} >= ${ago(7).toISOString()}::timestamptz))::int`,
      last30: sql<number>`(count(*) filter (where ${lead.createdAt} >= ${ago(30).toISOString()}::timestamptz))::int`,
      overdue: sql<number>`(count(*) filter (where ${lead.followUpAt} < ${now.toISOString()}::timestamptz and ${lead.state} in (${openList})))::int`,
      upcoming: sql<number>`(count(*) filter (where ${lead.followUpAt} >= ${now.toISOString()}::timestamptz and ${lead.followUpAt} < ${week.toISOString()}::timestamptz and ${lead.state} in (${openList})))::int`,
      unassignedOpen: sql<number>`(count(*) filter (where ${lead.assignedStaffId} is null and ${lead.state} in (${openList})))::int`,
    })
    .from(lead);
  const grouped = await db.select({ state: lead.state, n: sql<number>`count(*)::int` }).from(lead).groupBy(lead.state);
  const byState = Object.fromEntries(LEAD_STATES.map((s) => [s, 0])) as Record<LeadState, number>;
  for (const g of grouped) byState[g.state] = g.n;
  return {
    total: totals?.total ?? 0,
    byState,
    created: { today: totals?.today ?? 0, last7Days: totals?.last7 ?? 0, last30Days: totals?.last30 ?? 0 },
    followUps: { overdue: totals?.overdue ?? 0, next7Days: totals?.upcoming ?? 0 },
    unassignedOpen: totals?.unassignedOpen ?? 0,
  };
}

export async function getLead(db: Database, ctx: Ctx, id: string) {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Lead not found.");
  const [row] = await db.select().from(lead).where(eq(lead.id, id)).limit(1);
  if (!row) throw new AdminError("NOT_FOUND", "Lead not found.");
  const notes = await db
    .select({ id: leadNote.id, body: leadNote.body, authorStaffId: leadNote.authorStaffId, authorName: user.name, createdAt: leadNote.createdAt })
    .from(leadNote)
    .innerJoin(user, eq(user.id, leadNote.authorStaffId))
    .where(eq(leadNote.leadId, id))
    .orderBy(desc(leadNote.createdAt), desc(leadNote.id));
  const timeline = await db
    .select({ id: auditEvent.id, action: auditEvent.action, actorId: auditEvent.actorId, actorType: auditEvent.actorType, metadata: auditEvent.metadata, occurredAt: auditEvent.occurredAt })
    .from(auditEvent)
    .where(and(eq(auditEvent.entityType, "lead"), eq(auditEvent.entityId, id)))
    .orderBy(desc(auditEvent.occurredAt), desc(auditEvent.id))
    .limit(200);
  const notifications = await db
    .select({ id: outbox.id, kind: outbox.kind, recipientType: outbox.recipientType, state: outbox.state, attemptCount: outbox.attemptCount, lastErrorCode: outbox.lastErrorCode, nextAttemptAt: outbox.nextAttemptAt, createdAt: outbox.createdAt })
    .from(outbox)
    .where(eq(outbox.resourceId, id))
    .orderBy(desc(outbox.createdAt));
  const renewal = row.source === "portal_renewal" ? await renewalLinkOfLead(db, id) : null;
  return { lead: row, notes, timeline, notifications, renewal };
}

export async function updateLead(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string) {
  const parsed = leadUpdateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Lead not found.");
  if (!parsed.success) throw new AdminError("VALIDATION_ERROR", "Review the fields", zodFields(parsed.error));
  const data = parsed.data;

  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [current] = await tx.select().from(lead).where(eq(lead.id, id)).for("update").limit(1);
    if (!current) throw new AdminError("NOT_FOUND", "Lead not found.");
    if (current.version !== data.expectedVersion) {
      throw new AdminError("VERSION_CONFLICT", "This lead changed since you loaded it. Reload and try again.");
    }

    const set: Partial<typeof lead.$inferInsert> = {};
    const changed: string[] = [];
    let toState: LeadState | undefined;

    if (data.state !== undefined) {
      const check = checkTransition(current.state, data.state, data.reason);
      if (!check.ok) {
        throw new AdminError(check.code === "REASON_REQUIRED" ? "VALIDATION_ERROR" : "INVALID_TRANSITION", check.message, {
          [check.code === "REASON_REQUIRED" ? "reason" : "state"]: check.message,
        });
      }
      toState = data.state;
      set.state = data.state;
      set.stateReason = data.reason ?? null;
      changed.push("state");
    }
    if (data.assignedStaffId !== undefined && data.assignedStaffId !== current.assignedStaffId) {
      if (data.assignedStaffId !== null) {
        const [target] = await tx
          .select({ userId: staff.userId })
          .from(staff)
          .innerJoin(user, eq(user.id, staff.userId))
          .where(and(eq(staff.userId, data.assignedStaffId), eq(staff.role, "ADMIN"), eq(staff.active, true), eq(user.emailVerified, true)))
          .limit(1);
        if (!target) throw new AdminError("VALIDATION_ERROR", "Review the fields", { assignedStaffId: "Choose an active staff member" });
      }
      set.assignedStaffId = data.assignedStaffId;
      changed.push("assignedStaffId");
    }
    if (data.followUpAt !== undefined) {
      const next = data.followUpAt === null ? null : new Date(data.followUpAt);
      if (next?.getTime() !== current.followUpAt?.getTime()) {
        set.followUpAt = next;
        changed.push("followUpAt");
      }
    }
    if (changed.length === 0) throw new AdminError("VALIDATION_ERROR", "Review the fields", { state: "No changes to save" });

    const [updated] = await tx
      .update(lead)
      .set({ ...set, version: sql`${lead.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(lead.id, id), eq(lead.version, data.expectedVersion)))
      .returning();
    if (!updated) throw new AdminError("VERSION_CONFLICT", "This lead changed since you loaded it. Reload and try again.");

    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "lead",
      entityId: id,
      action: "LEAD_UPDATED",
      metadata: {
        fields: changed.join(","),
        version: updated.version,
        ...(toState ? { fromState: current.state, toState } : {}),
      },
      requestId,
    });
    return updated;
  });
}

export async function addNote(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string) {
  const parsed = leadNoteSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Lead not found.");
  if (!parsed.success) throw new AdminError("VALIDATION_ERROR", "Review the fields", zodFields(parsed.error));
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [exists] = await tx.select({ id: lead.id }).from(lead).where(eq(lead.id, id)).for("share").limit(1);
    if (!exists) throw new AdminError("NOT_FOUND", "Lead not found.");
    const [note] = await tx
      .insert(leadNote)
      .values({ leadId: id, authorStaffId: ctx.userId, body: parsed.data.body })
      .returning({ id: leadNote.id, body: leadNote.body, authorStaffId: leadNote.authorStaffId, createdAt: leadNote.createdAt });
    if (!note) throw new Error("note insert returned no row");
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "lead",
      entityId: id,
      action: "LEAD_NOTE_ADDED",
      metadata: { noteId: note.id, length: note.body.length },
      requestId,
    });
    return note;
  });
}

const EXPORT_HEADER = [
  "reference", "type", "state", "state_reason", "name", "organization", "email", "phone", "product_interest",
  "area", "budget_range", "requested_start", "requested_end", "assigned_staff_id", "follow_up_at", "created_at",
] as const;

/** ADMIN only, filter-scoped, capped at EXPORT_MAX_ROWS, audited in the same transaction. No brief, IP or tokens. */
export async function exportCsv(db: Database, ctx: Ctx, filters: LeadFilters, requestId?: string) {
  await assertActiveAdmin(db, ctx);
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const rows = await tx
      .select({
        reference: lead.reference, type: lead.type, state: lead.state, stateReason: lead.stateReason, name: lead.name,
        organization: lead.organization, email: lead.normalizedEmail, phone: lead.phoneE164, productInterest: lead.productInterest,
        area: lead.area, budgetRange: lead.budgetRange, requestedStart: lead.requestedStart, requestedEnd: lead.requestedEnd,
        assignedStaffId: lead.assignedStaffId, followUpAt: lead.followUpAt, createdAt: lead.createdAt,
      })
      .from(lead)
      .where(and(...filterConditions(filters, ctx)))
      .orderBy(desc(lead.createdAt), desc(lead.id))
      .limit(EXPORT_MAX_ROWS);
    const csv = toCsv(
      EXPORT_HEADER,
      rows.map((r) => [r.reference, r.type, r.state, r.stateReason, r.name, r.organization, r.email, r.phone, r.productInterest, r.area, r.budgetRange, r.requestedStart, r.requestedEnd, r.assignedStaffId, r.followUpAt, r.createdAt]),
    );
    const filterKeys = Object.entries(filters).filter(([, v]) => v !== undefined && v !== false).map(([k]) => k).sort();
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "lead_export",
      entityId: ctx.userId,
      action: "LEADS_EXPORTED",
      metadata: { rowCount: rows.length, filterKeys: filterKeys.join(","), capped: rows.length >= EXPORT_MAX_ROWS },
      requestId,
    });
    return { csv, rowCount: rows.length };
  });
}
