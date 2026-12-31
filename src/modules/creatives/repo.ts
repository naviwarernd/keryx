import "server-only";
import { and, asc, desc, eq, inArray, isNull, lte, notExists, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, bookingLine, creativeVersion, fileAsset, membership, organization, user } from "@/db/schema";
import { creativeCoverage } from "./pure";

export type AssetRow = typeof fileAsset.$inferSelect;
export type VersionRow = typeof creativeVersion.$inferSelect;

/** Serializes creative work per booking (version numbers, supersede, approvals). Released at commit. */
export async function lockBookingCreatives(tx: DbExecutor, bookingId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"creative:" + bookingId}))`);
}

export async function findActiveMember(executor: DbExecutor, userId: string, organizationId: string) {
  const [row] = await executor
    .select({ role: membership.role })
    .from(membership)
    .innerJoin(organization, eq(organization.id, membership.organizationId))
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.userId, userId), eq(membership.organizationId, organizationId), eq(membership.status, "ACTIVE"), eq(organization.lifecycle, "ACTIVE"), eq(user.emailVerified, true)))
    .limit(1)
    .for("share", { of: membership });
  return row ?? null;
}

export async function findOwnBooking(executor: DbExecutor, bookingId: string, organizationId: string) {
  const [row] = await executor
    .select({ id: booking.id, status: booking.status })
    .from(booking)
    .where(and(eq(booking.id, bookingId), eq(booking.organizationId, organizationId)))
    .limit(1);
  return row ?? null;
}

export async function lineBelongsToBooking(executor: DbExecutor, lineId: string, bookingId: string): Promise<boolean> {
  const [row] = await executor.select({ id: bookingLine.id }).from(bookingLine).where(and(eq(bookingLine.id, lineId), eq(bookingLine.bookingId, bookingId))).limit(1);
  return !!row;
}

export async function insertAsset(tx: DbExecutor, values: typeof fileAsset.$inferInsert): Promise<AssetRow> {
  const [row] = await tx.insert(fileAsset).values(values).returning();
  if (!row) throw new Error("asset insert returned no row");
  return row;
}

/** Locks an own-organization creative asset row. Foreign and unknown ids are indistinguishable (null). */
export async function lockOwnAsset(tx: DbExecutor, assetId: string, organizationId: string): Promise<AssetRow | null> {
  const [row] = await tx
    .select()
    .from(fileAsset)
    .where(and(eq(fileAsset.id, assetId), eq(fileAsset.organizationId, organizationId), eq(fileAsset.category, "CREATIVE")))
    .for("update")
    .limit(1);
  return row ?? null;
}

export async function findOwnAsset(executor: DbExecutor, assetId: string, organizationId: string): Promise<AssetRow | null> {
  const [row] = await executor
    .select()
    .from(fileAsset)
    .where(and(eq(fileAsset.id, assetId), eq(fileAsset.organizationId, organizationId), eq(fileAsset.category, "CREATIVE")))
    .limit(1);
  return row ?? null;
}

export async function updateAsset(tx: DbExecutor, id: string, patch: Partial<typeof fileAsset.$inferInsert>): Promise<AssetRow> {
  const [row] = await tx.update(fileAsset).set(patch).where(eq(fileAsset.id, id)).returning();
  if (!row) throw new Error("asset update returned no row");
  return row;
}

export async function versionOfAsset(executor: DbExecutor, assetId: string): Promise<VersionRow | null> {
  const [row] = await executor.select().from(creativeVersion).where(eq(creativeVersion.fileAssetId, assetId)).limit(1);
  return row ?? null;
}

export async function findVersion(executor: DbExecutor, id: string): Promise<VersionRow | null> {
  const [row] = await executor.select().from(creativeVersion).where(eq(creativeVersion.id, id)).limit(1);
  return row ?? null;
}

export async function lockVersion(tx: DbExecutor, id: string): Promise<VersionRow | null> {
  const [row] = await tx.select().from(creativeVersion).where(eq(creativeVersion.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function findAsset(executor: DbExecutor, id: string): Promise<AssetRow | null> {
  const [row] = await executor.select().from(fileAsset).where(eq(fileAsset.id, id)).limit(1);
  return row ?? null;
}

export async function lockAsset(tx: DbExecutor, id: string): Promise<AssetRow | null> {
  const [row] = await tx.select().from(fileAsset).where(eq(fileAsset.id, id)).for("update").limit(1);
  return row ?? null;
}

const scopeCondition = (bookingId: string, lineId: string | null) =>
  and(eq(creativeVersion.bookingId, bookingId), lineId === null ? isNull(creativeVersion.bookingLineId) : eq(creativeVersion.bookingLineId, lineId));

/** Next version number in the scope (the booking when no line is given, otherwise the line). Call under lockBookingCreatives. */
export async function nextVersionNo(tx: DbExecutor, bookingId: string, lineId: string | null): Promise<number> {
  const [row] = await tx.select({ n: sql<number>`coalesce(max(${creativeVersion.versionNo}), 0)::int` }).from(creativeVersion).where(scopeCondition(bookingId, lineId));
  return (row?.n ?? 0) + 1;
}

export async function insertVersion(tx: DbExecutor, values: typeof creativeVersion.$inferInsert): Promise<VersionRow> {
  const [row] = await tx.insert(creativeVersion).values(values).returning();
  if (!row) throw new Error("creative version insert returned no row");
  return row;
}

export async function updateVersion(tx: DbExecutor, id: string, expectedVersion: number, patch: Partial<typeof creativeVersion.$inferInsert>): Promise<VersionRow | null> {
  const [row] = await tx
    .update(creativeVersion)
    .set({ ...patch, version: sql`${creativeVersion.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(creativeVersion.id, id), eq(creativeVersion.version, expectedVersion)))
    .returning();
  return row ?? null;
}

/** Marks sibling versions of one status in the scope SUPERSEDED. Returns the ids that changed. */
export async function supersedeInScope(tx: DbExecutor, bookingId: string, lineId: string | null, status: "APPROVED" | "IN_REVIEW", exceptId: string): Promise<string[]> {
  const rows = await tx
    .update(creativeVersion)
    .set({ status: "SUPERSEDED", version: sql`${creativeVersion.version} + 1`, updatedAt: sql`now()` })
    .where(and(scopeCondition(bookingId, lineId), eq(creativeVersion.status, status), sql`${creativeVersion.id} <> ${exceptId}`))
    .returning({ id: creativeVersion.id });
  return rows.map((r) => r.id);
}

/** Moves the booking-line pointer to the newly approved version (line scope: that line; booking scope: lines without their own pointer or pointing at a replaced version). */
export async function repointLines(tx: DbExecutor, bookingId: string, lineId: string | null, versionId: string, replacedIds: string[]): Promise<void> {
  const condition =
    lineId !== null
      ? and(eq(bookingLine.bookingId, bookingId), eq(bookingLine.id, lineId))
      : and(eq(bookingLine.bookingId, bookingId), replacedIds.length ? sql`(${bookingLine.currentApprovedCreativeId} is null or ${inArray(bookingLine.currentApprovedCreativeId, replacedIds)})` : isNull(bookingLine.currentApprovedCreativeId));
  await tx.update(bookingLine).set({ currentApprovedCreativeId: versionId }).where(condition);
}

/** Booking gate facts: the booking lines and the scopes of its APPROVED versions whose asset is VERIFIED. */
export async function bookingCreativeGate(executor: DbExecutor, bookingId: string) {
  const lines = await executor.select({ id: bookingLine.id }).from(bookingLine).where(eq(bookingLine.bookingId, bookingId)).orderBy(asc(bookingLine.id));
  const approved = await executor
    .select({ lineId: creativeVersion.bookingLineId, decisionAt: creativeVersion.decisionAt })
    .from(creativeVersion)
    .innerJoin(fileAsset, eq(fileAsset.id, creativeVersion.fileAssetId))
    .where(and(eq(creativeVersion.bookingId, bookingId), eq(creativeVersion.status, "APPROVED"), eq(fileAsset.status, "VERIFIED"), eq(fileAsset.category, "CREATIVE")));
  const coverage = creativeCoverage(lines.map((l) => l.id), approved.map((a) => a.lineId));
  const times = approved.map((a) => a.decisionAt).filter((d): d is Date => d !== null);
  const recordedAt = times.length ? new Date(Math.max(...times.map((d) => d.getTime()))) : null;
  return { ...coverage, recordedAt };
}

export type ListFilter = { status?: VersionRow["status"]; bookingId?: string; limit: number };

/** Staff queue: IN_REVIEW first, then QUARANTINED, then newest. */
export async function listVersions(executor: DbExecutor, filter: ListFilter) {
  const rank = sql<number>`case ${creativeVersion.status} when 'IN_REVIEW' then 0 when 'QUARANTINED' then 1 when 'UPLOADED' then 2 else 3 end`;
  return executor
    .select({
      id: creativeVersion.id,
      bookingId: creativeVersion.bookingId,
      bookingLineId: creativeVersion.bookingLineId,
      versionNo: creativeVersion.versionNo,
      status: creativeVersion.status,
      mime: creativeVersion.mime,
      widthPx: creativeVersion.widthPx,
      heightPx: creativeVersion.heightPx,
      sha256: creativeVersion.sha256,
      fileAssetId: creativeVersion.fileAssetId,
      rightsAckAt: creativeVersion.rightsAckAt,
      regulatoryClearanceRef: creativeVersion.regulatoryClearanceRef,
      rejectionReason: creativeVersion.rejectionReason,
      decisionAt: creativeVersion.decisionAt,
      version: creativeVersion.version,
      createdAt: creativeVersion.createdAt,
      assetStatus: fileAsset.status,
      scanStatus: fileAsset.scanStatus,
      scanOverrideAt: fileAsset.scanOverrideAt,
      scanEngine: fileAsset.scanEngine,
      bookingReference: booking.reference,
    })
    .from(creativeVersion)
    .innerJoin(fileAsset, eq(fileAsset.id, creativeVersion.fileAssetId))
    .innerJoin(booking, eq(booking.id, creativeVersion.bookingId))
    .where(and(filter.status ? eq(creativeVersion.status, filter.status) : undefined, filter.bookingId ? eq(creativeVersion.bookingId, filter.bookingId) : undefined))
    .orderBy(asc(rank), desc(creativeVersion.createdAt), asc(creativeVersion.id))
    .limit(filter.limit);
}

/** Purge candidates: failed or abandoned creative assets past retention that no immutable creative_version points at. */
export async function purgeCandidates(executor: DbExecutor, now: Date, limit: number): Promise<string[]> {
  const rows = await executor
    .select({ id: fileAsset.id })
    .from(fileAsset)
    .where(
      and(
        eq(fileAsset.category, "CREATIVE"),
        inArray(fileAsset.status, ["UPLOADING", "REJECTED"]),
        lte(fileAsset.retentionUntil, now),
        notExists(executor.select({ one: sql`1` }).from(creativeVersion).where(eq(creativeVersion.fileAssetId, fileAsset.id))),
      ),
    )
    .orderBy(asc(fileAsset.retentionUntil), asc(fileAsset.id))
    .limit(limit);
  return rows.map((r) => r.id);
}

/** Locks one candidate (skipping rows another purge holds) and re-checks eligibility. */
export async function lockPurgeCandidate(tx: DbExecutor, id: string, now: Date): Promise<AssetRow | null> {
  const [row] = await tx
    .select()
    .from(fileAsset)
    .where(
      and(
        eq(fileAsset.id, id),
        eq(fileAsset.category, "CREATIVE"),
        inArray(fileAsset.status, ["UPLOADING", "REJECTED"]),
        lte(fileAsset.retentionUntil, now),
        notExists(tx.select({ one: sql`1` }).from(creativeVersion).where(eq(creativeVersion.fileAssetId, fileAsset.id))),
      ),
    )
    .for("update", { skipLocked: true })
    .limit(1);
  return row ?? null;
}

export async function deleteAsset(tx: DbExecutor, id: string): Promise<void> {
  await tx.delete(fileAsset).where(eq(fileAsset.id, id));
}
