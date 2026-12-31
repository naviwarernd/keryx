import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, bookingActivation, bookingCancellation, bookingGateRecord, bookingLine, bookingSchedule, incident, invoice, paymentAdjustment } from "@/db/schema";

export type BookingRow = typeof booking.$inferSelect;
export type ScheduleRow = typeof bookingSchedule.$inferSelect;
export type IncidentRow = typeof incident.$inferSelect;

export async function lockBookingRow(tx: DbExecutor, id: string): Promise<BookingRow | null> {
  const [row] = await tx.select().from(booking).where(eq(booking.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function findBookingRow(executor: DbExecutor, id: string): Promise<BookingRow | null> {
  const [row] = await executor.select().from(booking).where(eq(booking.id, id)).limit(1);
  return row ?? null;
}

/** Bumps the booking version (and applies a patch) once the caller holds the row lock and has checked the version. */
export async function updateBookingRow(tx: DbExecutor, id: string, expectedVersion: number, patch: Partial<typeof booking.$inferInsert>): Promise<BookingRow | null> {
  const [row] = await tx
    .update(booking)
    .set({ ...patch, version: sql`${booking.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(booking.id, id), eq(booking.version, expectedVersion)))
    .returning();
  return row ?? null;
}

/** Distinct placements the booking runs on. */
export async function placementIdsOf(executor: DbExecutor, bookingId: string): Promise<string[]> {
  const rows = await executor.select({ id: bookingLine.placementId }).from(bookingLine).where(eq(bookingLine.bookingId, bookingId)).groupBy(bookingLine.placementId).orderBy(asc(bookingLine.placementId));
  return rows.map((r) => r.id);
}

export async function findSchedule(executor: DbExecutor, bookingId: string): Promise<ScheduleRow | null> {
  const [row] = await executor.select().from(bookingSchedule).where(eq(bookingSchedule.bookingId, bookingId)).limit(1);
  return row ?? null;
}

export async function upsertSchedule(tx: DbExecutor, values: { bookingId: string; operatingWindow: string; loopDescription: string | null; deviceReference: string; recordedBy: string }): Promise<ScheduleRow> {
  const [row] = await tx
    .insert(bookingSchedule)
    .values(values)
    .onConflictDoUpdate({
      target: bookingSchedule.bookingId,
      set: { operatingWindow: values.operatingWindow, loopDescription: values.loopDescription, deviceReference: values.deviceReference, recordedBy: values.recordedBy, updatedAt: sql`now()`, version: sql`${bookingSchedule.version} + 1` },
    })
    .returning();
  if (!row) throw new Error("schedule upsert returned no row");
  return row;
}

export async function insertGateRecord(tx: DbExecutor, values: typeof bookingGateRecord.$inferInsert): Promise<void> {
  await tx.insert(bookingGateRecord).values(values);
}

export async function findActivation(executor: DbExecutor, bookingId: string) {
  const [row] = await executor.select().from(bookingActivation).where(eq(bookingActivation.bookingId, bookingId)).limit(1);
  return row ?? null;
}
export async function insertActivation(tx: DbExecutor, values: typeof bookingActivation.$inferInsert): Promise<void> {
  await tx.insert(bookingActivation).values(values);
}

export async function findCancellation(executor: DbExecutor, bookingId: string) {
  const [row] = await executor.select().from(bookingCancellation).where(eq(bookingCancellation.bookingId, bookingId)).limit(1);
  return row ?? null;
}
export async function insertCancellation(tx: DbExecutor, values: typeof bookingCancellation.$inferInsert): Promise<void> {
  await tx.insert(bookingCancellation).values(values);
}

// ---------------------------------------------------------------- incidents

export async function incidentsOfPlacements(executor: DbExecutor, placementIds: string[]): Promise<IncidentRow[]> {
  if (placementIds.length === 0) return [];
  return executor.select().from(incident).where(inArray(incident.placementId, placementIds)).orderBy(desc(incident.openedAt), desc(incident.id));
}

export async function listIncidentRows(executor: DbExecutor, filter: { placementId?: string; state?: "OPEN" | "RESOLVED" }): Promise<IncidentRow[]> {
  return executor
    .select()
    .from(incident)
    .where(and(filter.placementId ? eq(incident.placementId, filter.placementId) : undefined, filter.state ? eq(incident.state, filter.state) : undefined))
    .orderBy(desc(incident.openedAt), desc(incident.id))
    .limit(200);
}

export async function findIncident(executor: DbExecutor, id: string): Promise<IncidentRow | null> {
  const [row] = await executor.select().from(incident).where(eq(incident.id, id)).limit(1);
  return row ?? null;
}
export async function lockIncident(tx: DbExecutor, id: string): Promise<IncidentRow | null> {
  const [row] = await tx.select().from(incident).where(eq(incident.id, id)).for("update").limit(1);
  return row ?? null;
}

/** LIVE bookings that run on the placement (the ones an incident blocks). */
export async function liveBookingCount(executor: DbExecutor, placementId: string): Promise<number> {
  const [row] = await executor
    .select({ n: sql<number>`count(distinct ${booking.id})::int` })
    .from(booking)
    .innerJoin(bookingLine, eq(bookingLine.bookingId, booking.id))
    .where(and(eq(bookingLine.placementId, placementId), eq(booking.status, "LIVE")));
  return row?.n ?? 0;
}

/** Number of OPEN incidents on the placements of each booking. One query for a whole page of bookings. */
export async function openIncidentCountsByBooking(executor: DbExecutor, bookingIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(bookingIds.map((id) => [id, 0]));
  if (bookingIds.length === 0) return out;
  const rows = await executor
    .select({ bookingId: bookingLine.bookingId, n: sql<number>`count(distinct ${incident.id})::int` })
    .from(bookingLine)
    .innerJoin(incident, and(eq(incident.placementId, bookingLine.placementId), eq(incident.state, "OPEN")))
    .where(inArray(bookingLine.bookingId, bookingIds))
    .groupBy(bookingLine.bookingId);
  for (const r of rows) out.set(r.bookingId, r.n);
  return out;
}

/** Total of the recorded refund or credit adjustments across every invoice of a booking (a reissued invoice keeps its own records). */
export async function adjustmentTotalForBooking(executor: DbExecutor, bookingId: string, kind: "REFUND" | "CREDIT"): Promise<bigint> {
  const [row] = await executor
    .select({ total: sql<string>`coalesce(sum(${paymentAdjustment.amountPesewas}), 0)::text` })
    .from(paymentAdjustment)
    .innerJoin(invoice, eq(invoice.id, paymentAdjustment.invoiceId))
    .where(and(eq(invoice.bookingId, bookingId), eq(paymentAdjustment.kind, kind)));
  return BigInt(row?.total ?? "0");
}
