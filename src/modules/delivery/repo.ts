import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, lte, or, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, bookingLine, creativeVersion, deliveryCoverage, deliveryCreativeMap, deliveryDeviceMap, deliveryEvent, evidence, fileAsset, incident, ingestionBatch, placement, report } from "@/db/schema";

export type BatchRow = typeof ingestionBatch.$inferSelect;
export type EvidenceRow = typeof evidence.$inferSelect;
export type ReportRow = typeof report.$inferSelect;
export type AssetRow = typeof fileAsset.$inferSelect;

// ---------------------------------------------------------------- import

export async function findBatchByKey(executor: DbExecutor, key: string): Promise<BatchRow | null> {
  const [row] = await executor.select().from(ingestionBatch).where(eq(ingestionBatch.batchKey, key)).limit(1);
  return row ?? null;
}

/** Serializes concurrent applies of the same input: the second waits here until the first commits, then finds the batch and replays. */
export async function lockBatchKey(tx: DbExecutor, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`delivery.import:${key}`}, 0))`);
}

/** Null when a batch with this key already exists (committed, or committed by the concurrent transaction this one waited for). */
export async function insertBatch(tx: DbExecutor, values: typeof ingestionBatch.$inferInsert): Promise<BatchRow | null> {
  const [row] = await tx.insert(ingestionBatch).values(values).onConflictDoNothing({ target: ingestionBatch.batchKey }).returning();
  return row ?? null;
}

export async function listBatches(executor: DbExecutor, limit: number): Promise<BatchRow[]> {
  return executor.select().from(ingestionBatch).orderBy(desc(ingestionBatch.createdAt), desc(ingestionBatch.id)).limit(limit);
}

export async function activeDevices(executor: DbExecutor, sourceSystem: string): Promise<Map<string, string>> {
  const rows = await executor.select({ deviceRef: deliveryDeviceMap.deviceRef, placementId: deliveryDeviceMap.placementId }).from(deliveryDeviceMap).where(and(eq(deliveryDeviceMap.sourceSystem, sourceSystem), eq(deliveryDeviceMap.active, true)));
  return new Map(rows.map((r) => [r.deviceRef, r.placementId]));
}

/** Versions that were approved at some point (APPROVED, or SUPERSEDED after a decision), keyed by vendor creative id. */
export async function activeCreatives(executor: DbExecutor, sourceSystem: string) {
  const rows = await executor
    .select({ vendorCreativeId: deliveryCreativeMap.vendorCreativeId, creativeVersionId: creativeVersion.id, bookingId: creativeVersion.bookingId, bookingLineId: creativeVersion.bookingLineId, decisionAt: creativeVersion.decisionAt })
    .from(deliveryCreativeMap)
    .innerJoin(creativeVersion, eq(creativeVersion.id, deliveryCreativeMap.creativeVersionId))
    .where(and(eq(deliveryCreativeMap.sourceSystem, sourceSystem), eq(deliveryCreativeMap.active, true), inArray(creativeVersion.status, ["APPROVED", "SUPERSEDED"]), isNotNull(creativeVersion.decisionAt), isNotNull(creativeVersion.decisionBy)));
  return new Map(rows.map((r) => [r.vendorCreativeId, { creativeVersionId: r.creativeVersionId, bookingId: r.bookingId, bookingLineId: r.bookingLineId, approvedAtMs: r.decisionAt!.getTime() }]));
}

/** Lines on the given placements whose booking is LIVE or COMPLETED. Dates come back as strings (Accra dates). */
export async function countableLines(executor: DbExecutor, placementIds: string[]) {
  if (placementIds.length === 0) return [];
  return executor
    .select({ id: bookingLine.id, bookingId: bookingLine.bookingId, placementId: bookingLine.placementId, startDate: bookingLine.startDate, endDate: bookingLine.endDate, bookingStatus: booking.status })
    .from(bookingLine)
    .innerJoin(booking, eq(booking.id, bookingLine.bookingId))
    .where(and(inArray(bookingLine.placementId, placementIds), inArray(booking.status, ["LIVE", "COMPLETED"])));
}

/** Stored dedupe keys among the given event ids for one source system. */
export async function existingEventKeys(executor: DbExecutor, sourceSystem: string, eventIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < eventIds.length; i += 2000) {
    const rows = await executor
      .select({ deviceRef: deliveryEvent.deviceRef, externalEventId: deliveryEvent.externalEventId })
      .from(deliveryEvent)
      .where(and(eq(deliveryEvent.sourceSystem, sourceSystem), inArray(deliveryEvent.externalEventId, eventIds.slice(i, i + 2000))));
    for (const r of rows) out.add(`${r.deviceRef}\u0000${r.externalEventId}`);
  }
  return out;
}

export type EventInsert = typeof deliveryEvent.$inferInsert;

/** Inserts validated events; a row that already exists (unique source system, device, event id) is skipped. Returns how many rows were new. */
export async function insertEvents(tx: DbExecutor, rows: EventInsert[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const result = await tx
      .insert(deliveryEvent)
      .values(rows.slice(i, i + 500))
      .onConflictDoNothing({ target: [deliveryEvent.sourceSystem, deliveryEvent.deviceRef, deliveryEvent.externalEventId] })
      .returning({ id: deliveryEvent.id });
    inserted += result.length;
  }
  return inserted;
}

export async function insertCoverage(tx: DbExecutor, rows: Array<typeof deliveryCoverage.$inferInsert>): Promise<void> {
  if (rows.length) await tx.insert(deliveryCoverage).values(rows).onConflictDoNothing();
}

// ---------------------------------------------------------------- mappings

export async function listDeviceMaps(executor: DbExecutor) {
  return executor.select().from(deliveryDeviceMap).orderBy(desc(deliveryDeviceMap.active), asc(deliveryDeviceMap.sourceSystem), asc(deliveryDeviceMap.deviceRef)).limit(500);
}
export async function listCreativeMaps(executor: DbExecutor) {
  return executor.select().from(deliveryCreativeMap).orderBy(desc(deliveryCreativeMap.active), asc(deliveryCreativeMap.sourceSystem), asc(deliveryCreativeMap.vendorCreativeId)).limit(500);
}
export async function placementExists(executor: DbExecutor, id: string): Promise<boolean> {
  const [row] = await executor.select({ id: placement.id }).from(placement).where(eq(placement.id, id)).limit(1);
  return !!row;
}
export async function creativeVersionExists(executor: DbExecutor, id: string): Promise<boolean> {
  const [row] = await executor.select({ id: creativeVersion.id }).from(creativeVersion).where(eq(creativeVersion.id, id)).limit(1);
  return !!row;
}
export async function insertDeviceMap(tx: DbExecutor, values: typeof deliveryDeviceMap.$inferInsert) {
  const [row] = await tx.insert(deliveryDeviceMap).values(values).onConflictDoNothing().returning();
  return row ?? null;
}
export async function insertCreativeMap(tx: DbExecutor, values: typeof deliveryCreativeMap.$inferInsert) {
  const [row] = await tx.insert(deliveryCreativeMap).values(values).onConflictDoNothing().returning();
  return row ?? null;
}
export async function deactivateDeviceMap(tx: DbExecutor, id: string) {
  const [row] = await tx.update(deliveryDeviceMap).set({ active: false, deactivatedAt: sql`now()` }).where(and(eq(deliveryDeviceMap.id, id), eq(deliveryDeviceMap.active, true))).returning();
  return row ?? null;
}
export async function deactivateCreativeMap(tx: DbExecutor, id: string) {
  const [row] = await tx.update(deliveryCreativeMap).set({ active: false, deactivatedAt: sql`now()` }).where(and(eq(deliveryCreativeMap.id, id), eq(deliveryCreativeMap.active, true))).returning();
  return row ?? null;
}

// ---------------------------------------------------------------- booking facts for evidence and reports

export async function linesOfBooking(executor: DbExecutor, bookingId: string) {
  return executor
    .select({ id: bookingLine.id, placementId: bookingLine.placementId, startDate: bookingLine.startDate, endDate: bookingLine.endDate, format: placement.format })
    .from(bookingLine)
    .innerJoin(placement, eq(placement.id, bookingLine.placementId))
    .where(eq(bookingLine.bookingId, bookingId))
    .orderBy(asc(bookingLine.id));
}

export async function lineOfBooking(executor: DbExecutor, bookingId: string, lineId: string) {
  return (await linesOfBooking(executor, bookingId)).find((l) => l.id === lineId) ?? null;
}

/** Count of unique validated completed events for the booking's lines whose play lies inside [from, to). */
export async function completedEventCount(executor: DbExecutor, lineIds: string[], from: Date, to: Date): Promise<number> {
  if (lineIds.length === 0) return 0;
  const [row] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(deliveryEvent)
    .where(and(inArray(deliveryEvent.bookingLineId, lineIds), eq(deliveryEvent.outcome, "COMPLETED"), isNotNull(deliveryEvent.validatedAt), isNotNull(deliveryEvent.creativeVersionId), sql`${deliveryEvent.startedAt} >= ${from}`, sql`${deliveryEvent.completedAt} <= ${to}`));
  return row?.n ?? 0;
}

/** Declared coverage rows for the lines, with the gaps of their batch. */
export async function coverageOfLines(executor: DbExecutor, lineIds: string[]) {
  if (lineIds.length === 0) return [];
  return executor
    .select({ bookingLineId: deliveryCoverage.bookingLineId, deviceRef: deliveryCoverage.deviceRef, coveredFrom: deliveryCoverage.coveredFrom, coveredTo: deliveryCoverage.coveredTo, batchId: ingestionBatch.id, sourceSystem: ingestionBatch.sourceSystem, fileSha256: ingestionBatch.fileSha256, knownGaps: ingestionBatch.knownGaps })
    .from(deliveryCoverage)
    .innerJoin(ingestionBatch, eq(ingestionBatch.id, deliveryCoverage.ingestionBatchId))
    .where(inArray(deliveryCoverage.bookingLineId, lineIds));
}

/** Devices actively mapped to the placements: the ones that SHOULD be logging. */
export async function expectedDevices(executor: DbExecutor, placementIds: string[]): Promise<string[]> {
  if (placementIds.length === 0) return [];
  const rows = await executor.select({ deviceRef: deliveryDeviceMap.deviceRef }).from(deliveryDeviceMap).where(and(inArray(deliveryDeviceMap.placementId, placementIds), eq(deliveryDeviceMap.active, true)));
  return [...new Set(rows.map((r) => r.deviceRef))].sort();
}

/** Incidents on the placements that touch [from, to) or whose interval was never recorded. */
export async function incidentsForPeriod(executor: DbExecutor, placementIds: string[], from: Date, to: Date) {
  if (placementIds.length === 0) return [];
  return executor
    .select({ id: incident.id, affectedFrom: incident.affectedFrom, affectedTo: incident.affectedTo, state: incident.state, openedAt: incident.openedAt })
    .from(incident)
    .where(and(inArray(incident.placementId, placementIds), or(and(isNotNull(incident.affectedFrom), isNotNull(incident.affectedTo), lt(incident.affectedFrom, to), gt(incident.affectedTo, from)), sql`(${incident.affectedFrom} is null or ${incident.affectedTo} is null) and ${incident.openedAt} < ${to} and (${incident.resolvedAt} is null or ${incident.resolvedAt} > ${from})`)));
}

// ---------------------------------------------------------------- evidence

export async function insertAsset(tx: DbExecutor, values: typeof fileAsset.$inferInsert): Promise<AssetRow> {
  const [row] = await tx.insert(fileAsset).values(values).returning();
  if (!row) throw new Error("file asset insert returned no row");
  return row;
}
export async function lockEvidenceAsset(tx: DbExecutor, assetId: string): Promise<AssetRow | null> {
  const [row] = await tx.select().from(fileAsset).where(and(eq(fileAsset.id, assetId), eq(fileAsset.category, "EVIDENCE"))).for("update").limit(1);
  return row ?? null;
}
export async function updateAsset(tx: DbExecutor, id: string, patch: Partial<typeof fileAsset.$inferInsert>): Promise<AssetRow> {
  const [row] = await tx.update(fileAsset).set(patch).where(eq(fileAsset.id, id)).returning();
  if (!row) throw new Error("file asset update returned no row");
  return row;
}
export async function findAsset(executor: DbExecutor, id: string): Promise<AssetRow | null> {
  const [row] = await executor.select().from(fileAsset).where(eq(fileAsset.id, id)).limit(1);
  return row ?? null;
}
export async function evidenceOfAsset(executor: DbExecutor, assetId: string): Promise<EvidenceRow | null> {
  const [row] = await executor.select().from(evidence).where(eq(evidence.fileAssetId, assetId)).limit(1);
  return row ?? null;
}
export async function insertEvidence(tx: DbExecutor, values: typeof evidence.$inferInsert): Promise<EvidenceRow> {
  const [row] = await tx.insert(evidence).values(values).returning();
  if (!row) throw new Error("evidence insert returned no row");
  return row;
}
export async function lockEvidence(tx: DbExecutor, id: string): Promise<EvidenceRow | null> {
  const [row] = await tx.select().from(evidence).where(eq(evidence.id, id)).for("update").limit(1);
  return row ?? null;
}
export async function findEvidence(executor: DbExecutor, id: string): Promise<EvidenceRow | null> {
  const [row] = await executor.select().from(evidence).where(eq(evidence.id, id)).limit(1);
  return row ?? null;
}
export async function updateEvidence(tx: DbExecutor, id: string, expectedVersion: number, patch: Partial<typeof evidence.$inferInsert>): Promise<EvidenceRow | null> {
  const [row] = await tx
    .update(evidence)
    .set({ ...patch, version: sql`${evidence.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(evidence.id, id), eq(evidence.version, expectedVersion)))
    .returning();
  return row ?? null;
}
export async function evidenceOfLines(executor: DbExecutor, lineIds: string[]): Promise<EvidenceRow[]> {
  if (lineIds.length === 0) return [];
  return executor.select().from(evidence).where(inArray(evidence.bookingLineId, lineIds)).orderBy(desc(evidence.capturedAt), desc(evidence.id));
}
/** The booking an evidence row belongs to, via its line. */
export async function bookingIdOfLine(executor: DbExecutor, lineId: string): Promise<string | null> {
  const [row] = await executor.select({ bookingId: bookingLine.bookingId }).from(bookingLine).where(eq(bookingLine.id, lineId)).limit(1);
  return row?.bookingId ?? null;
}

// ---------------------------------------------------------------- reports

export async function nextRevision(tx: DbExecutor, bookingId: string, periodStart: string, periodEnd: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`coalesce(max(${report.revision}), 0)::int` })
    .from(report)
    .where(and(eq(report.bookingId, bookingId), eq(report.periodStart, periodStart), eq(report.periodEnd, periodEnd)));
  return (row?.n ?? 0) + 1;
}
export async function insertReport(tx: DbExecutor, values: typeof report.$inferInsert): Promise<ReportRow> {
  const [row] = await tx.insert(report).values(values).returning();
  if (!row) throw new Error("report insert returned no row");
  return row;
}
export async function findReport(executor: DbExecutor, id: string): Promise<ReportRow | null> {
  const [row] = await executor.select().from(report).where(eq(report.id, id)).limit(1);
  return row ?? null;
}
export async function lockReport(tx: DbExecutor, id: string): Promise<ReportRow | null> {
  const [row] = await tx.select().from(report).where(eq(report.id, id)).for("update").limit(1);
  return row ?? null;
}
export async function publishReportRow(tx: DbExecutor, id: string, expectedVersion: number, by: string): Promise<ReportRow | null> {
  const [row] = await tx
    .update(report)
    .set({ status: "PUBLISHED", approvedBy: by, approvedAt: sql`now()`, publishedBy: by, publishedAt: sql`now()`, version: sql`${report.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(report.id, id), eq(report.version, expectedVersion), eq(report.status, "DRAFT")))
    .returning();
  return row ?? null;
}
export async function reportsOfBooking(executor: DbExecutor, bookingId: string, publishedOnly: boolean): Promise<ReportRow[]> {
  return executor
    .select()
    .from(report)
    .where(publishedOnly ? and(eq(report.bookingId, bookingId), eq(report.status, "PUBLISHED")) : eq(report.bookingId, bookingId))
    .orderBy(desc(report.periodStart), desc(report.revision), desc(report.id));
}
/**
 * The B5 completion gate. A published report counts only when its period spans the whole contract (start to end) and it states at least one
 * figure: completed plays or log coverage for a screen, days covered for a wall. A one-day report, or one where every figure is unavailable,
 * does not pass; the audited exception (with a reason) remains the route for those cases.
 */
export async function hasPublishedReport(executor: DbExecutor, bookingId: string): Promise<{ publishedAt: Date } | null> {
  const [b] = await executor.select({ startDate: booking.startDate, endDate: booking.endDate }).from(booking).where(eq(booking.id, bookingId)).limit(1);
  if (!b) return null;
  const rows = await executor
    .select({ publishedAt: report.publishedAt, snapshot: report.metricsSnapshot })
    .from(report)
    .where(and(eq(report.bookingId, bookingId), eq(report.status, "PUBLISHED"), lte(report.periodStart, b.startDate), gte(report.periodEnd, b.endDate)))
    .orderBy(desc(report.publishedAt));
  for (const r of rows) {
    const snap = r.snapshot as { screen?: { completedPlays?: { status?: string }; coverageRatio?: { status?: string } } | null; wall?: { daysCovered?: { status?: string } } | null };
    const states = [snap.screen?.completedPlays?.status, snap.screen?.coverageRatio?.status, snap.wall?.daysCovered?.status];
    if (r.publishedAt && states.some((x) => x !== undefined && x !== "UNAVAILABLE")) return { publishedAt: r.publishedAt };
  }
  return null;
}
