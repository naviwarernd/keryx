import "server-only";
import { and, asc, desc, eq, ilike, inArray, lte, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { auditEvent, inventoryUnit, lead, organization, placement, quote, quoteLine, reservation, site } from "@/db/schema";
import type { QuoteStatus } from "./types";

export type QuoteRow = typeof quote.$inferSelect;
export type LineRow = typeof quoteLine.$inferSelect;
export type NewLine = typeof quoteLine.$inferInsert;
export type QuotePatch = Partial<typeof quote.$inferInsert>;

const POSITION = sql`coalesce((${quoteLine.scopeSnapshot}->>'position')::int, 0)`;

export async function lockQuote(tx: DbExecutor, id: string): Promise<QuoteRow | null> {
  const [row] = await tx.select().from(quote).where(eq(quote.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function findQuote(executor: DbExecutor, id: string): Promise<QuoteRow | null> {
  const [row] = await executor.select().from(quote).where(eq(quote.id, id)).limit(1);
  return row ?? null;
}

export async function linesOf(executor: DbExecutor, quoteId: string): Promise<LineRow[]> {
  return executor.select().from(quoteLine).where(eq(quoteLine.quoteId, quoteId)).orderBy(asc(POSITION), asc(quoteLine.id));
}

export async function insertQuote(tx: DbExecutor, values: typeof quote.$inferInsert): Promise<QuoteRow> {
  const [row] = await tx.insert(quote).values(values).returning();
  if (!row) throw new Error("quote insert returned no row");
  return row;
}

export async function insertLines(tx: DbExecutor, rows: NewLine[]): Promise<void> {
  if (rows.length) await tx.insert(quoteLine).values(rows);
}

/** Rewrites a line snapshot. Only legal while the quote is a DRAFT (the draft-only trigger refuses anything later). */
export async function setLineSnapshot(tx: DbExecutor, lineId: string, scopeSnapshot: unknown): Promise<void> {
  await tx.update(quoteLine).set({ scopeSnapshot }).where(eq(quoteLine.id, lineId));
}

export async function deleteLines(tx: DbExecutor, quoteId: string): Promise<void> {
  await tx.delete(quoteLine).where(eq(quoteLine.quoteId, quoteId));
}

/** Optimistic update: succeeds only for the expected version, then bumps the version. Null on a stale version. */
export async function updateQuoteRow(tx: DbExecutor, id: string, expectedVersion: number, patch: QuotePatch): Promise<QuoteRow | null> {
  const [row] = await tx
    .update(quote)
    .set({ ...patch, version: sql`${quote.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(quote.id, id), eq(quote.version, expectedVersion)))
    .returning();
  return row ?? null;
}

export type QuoteFilter = { status?: QuoteStatus; organizationId?: string; q?: string; limit: number; offset: number };

export async function listQuoteRows(executor: DbExecutor, f: QuoteFilter) {
  const where = and(
    f.status ? eq(quote.status, f.status) : undefined,
    f.organizationId ? eq(quote.organizationId, f.organizationId) : undefined,
    f.q ? ilike(quote.reference, `%${f.q.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
  );
  return executor
    .select({
      quote,
      organizationName: organization.displayName,
      lineCount: sql<number>`(select count(*)::int from quote_line ql where ql.quote_id = ${quote.id})`,
    })
    .from(quote)
    .innerJoin(organization, eq(organization.id, quote.organizationId))
    .where(where)
    .orderBy(desc(quote.updatedAt), asc(quote.id))
    .limit(f.limit)
    .offset(f.offset);
}

export async function findOrganization(executor: DbExecutor, id: string) {
  const [row] = await executor.select({ id: organization.id, displayName: organization.displayName, lifecycle: organization.lifecycle }).from(organization).where(eq(organization.id, id)).limit(1);
  return row ?? null;
}

export async function leadExists(executor: DbExecutor, id: string): Promise<boolean> {
  const [row] = await executor.select({ id: lead.id }).from(lead).where(eq(lead.id, id)).limit(1);
  return row !== undefined;
}

export type PlacementInfo = { id: string; format: "WALL" | "SCREEN"; slug: string; title: string; capacity: number; siteTitle: string; area: string | null; city: string | null };

export async function placementInfo(executor: DbExecutor, ids: string[]): Promise<Map<string, PlacementInfo>> {
  const out = new Map<string, PlacementInfo>();
  if (ids.length === 0) return out;
  const rows = await executor
    .select({ id: placement.id, format: placement.format, slug: placement.publicSlug, title: placement.publicTitle, capacity: placement.capacity, siteTitle: site.publicTitle, area: site.area, city: site.city })
    .from(placement)
    .innerJoin(site, eq(site.id, placement.siteId))
    .where(inArray(placement.id, ids));
  for (const r of rows) out.set(r.id, r);
  return out;
}

/** The revision that replaced this quote, if any. */
export async function successorOf(executor: DbExecutor, id: string) {
  const [row] = await executor.select({ id: quote.id, reference: quote.reference }).from(quote).where(eq(quote.supersedesQuoteId, id)).limit(1);
  return row ?? null;
}

/** HELD rows of the quote's lines with their unit key. Hold writes belong to the reservation engine; this only reads. */
export async function heldRows(executor: DbExecutor, quoteId: string) {
  return executor
    .select({ lineId: reservation.quoteLineId, unitKey: inventoryUnit.unitKey, startDate: reservation.startDate, endDate: reservation.endDate, holdExpiresAt: reservation.holdExpiresAt })
    .from(reservation)
    .innerJoin(quoteLine, eq(quoteLine.id, reservation.quoteLineId))
    .innerJoin(inventoryUnit, eq(inventoryUnit.id, reservation.inventoryUnitId))
    .where(and(eq(quoteLine.quoteId, quoteId), eq(reservation.state, "HELD")))
    .orderBy(asc(reservation.startDate), asc(inventoryUnit.unitKey), asc(reservation.id));
}

/** Releases every HELD row of the quote (withdraw, decline, expire, supersede). Returns the number released. */
export async function releaseHeldRows(tx: DbExecutor, quoteId: string): Promise<number> {
  const rows = await tx
    .update(reservation)
    .set({ state: "RELEASED", updatedAt: sql`now()`, version: sql`${reservation.version} + 1` })
    .where(and(eq(reservation.state, "HELD"), inArray(reservation.quoteLineId, tx.select({ id: quoteLine.id }).from(quoteLine).where(eq(quoteLine.quoteId, quoteId)))))
    .returning({ id: reservation.id });
  return rows.length;
}

export async function timeline(executor: DbExecutor, quoteId: string) {
  return executor
    .select({ id: auditEvent.id, action: auditEvent.action, actorType: auditEvent.actorType, occurredAt: auditEvent.occurredAt, metadata: auditEvent.metadata })
    .from(auditEvent)
    .where(and(eq(auditEvent.entityType, "quote"), eq(auditEvent.entityId, quoteId)))
    .orderBy(asc(auditEvent.occurredAt), asc(auditEvent.id))
    .limit(200);
}

/** SENT quotes whose validity has passed, oldest first. Locked with SKIP LOCKED so concurrent sweeps do not collide. */
export async function dueSentQuoteIds(tx: DbExecutor, now: Date, limit: number): Promise<string[]> {
  const rows = await tx
    .select({ id: quote.id })
    .from(quote)
    .where(and(eq(quote.status, "SENT"), lte(quote.validUntil, now)))
    .orderBy(asc(quote.validUntil), asc(quote.id))
    .limit(limit)
    .for("update", { skipLocked: true });
  return rows.map((r) => r.id);
}

/** Counts of units for the indicative availability read. */
export async function availabilityUnits(executor: DbExecutor, placementId: string) {
  return executor
    .select({ id: inventoryUnit.id, activeFrom: inventoryUnit.activeFrom, activeTo: inventoryUnit.activeTo })
    .from(inventoryUnit)
    .where(and(eq(inventoryUnit.placementId, placementId), eq(inventoryUnit.sellable, true), eq(inventoryUnit.operationalState, "ACTIVE")))
    .orderBy(asc(inventoryUnit.unitKey));
}

export async function overlappingActive(executor: DbExecutor, unitIds: string[], startDate: string, endDate: string, now: Date) {
  if (unitIds.length === 0) return [];
  return executor
    .select({ unitId: reservation.inventoryUnitId, state: reservation.state, holdExpiresAt: reservation.holdExpiresAt })
    .from(reservation)
    .where(
      and(
        inArray(reservation.inventoryUnitId, unitIds),
        inArray(reservation.state, ["HELD", "COMMITTED"]),
        sql`${reservation.startDate} < ${endDate}::date and ${reservation.endDate} > ${startDate}::date`,
        sql`(${reservation.state} = 'COMMITTED' or ${reservation.holdExpiresAt} > ${now})`,
      ),
    );
}
