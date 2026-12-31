import "server-only";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, bookingLine, inventoryUnit, placement, quoteLine, reservation } from "@/db/schema";
import { splitCommittedRange } from "./pure";

export type BookingRow = typeof booking.$inferSelect;
export type BookingLineRow = typeof bookingLine.$inferSelect;

/** Locks the sellable, active units of the placements in a fixed order (placement, unit key, id). Hold transactions all lock in this order. */
export async function lockSellableUnits(tx: DbExecutor, placementIds: string[]) {
  if (placementIds.length === 0) return [];
  return tx
    .select({ id: inventoryUnit.id, placementId: inventoryUnit.placementId, unitKey: inventoryUnit.unitKey, activeFrom: inventoryUnit.activeFrom, activeTo: inventoryUnit.activeTo })
    .from(inventoryUnit)
    .where(and(inArray(inventoryUnit.placementId, placementIds), eq(inventoryUnit.sellable, true), eq(inventoryUnit.operationalState, "ACTIVE")))
    .orderBy(asc(inventoryUnit.placementId), asc(inventoryUnit.unitKey), asc(inventoryUnit.id))
    .for("update");
}

/** Explicit expiry of due HELD rows on the given (already locked) units. `now` is a parameter, never NOW(). */
export async function expireHeldOnUnits(tx: DbExecutor, unitIds: string[], now: Date): Promise<number> {
  if (unitIds.length === 0) return 0;
  const rows = await tx
    .update(reservation)
    .set({ state: "EXPIRED", updatedAt: sql`now()`, version: sql`${reservation.version} + 1` })
    .where(and(inArray(reservation.inventoryUnitId, unitIds), eq(reservation.state, "HELD"), lte(reservation.holdExpiresAt, now)))
    .returning({ id: reservation.id });
  return rows.length;
}

/** Locks the given units in the same order hold uses (placement, unit key, id). With skipLocked, units another transaction holds are left out. */
async function lockUnitsInOrder(tx: DbExecutor, unitIds: string[], skipLocked: boolean): Promise<string[]> {
  if (unitIds.length === 0) return [];
  const rows = await tx
    .select({ id: inventoryUnit.id })
    .from(inventoryUnit)
    .where(inArray(inventoryUnit.id, unitIds))
    .orderBy(asc(inventoryUnit.placementId), asc(inventoryUnit.unitKey), asc(inventoryUnit.id))
    .for("update", skipLocked ? { skipLocked: true } : undefined);
  return rows.map((r) => r.id);
}

/** Locks (in hold order, waiting if needed) every unit that currently carries a HELD row of the given quotes. Call after the quote locks, before touching reservation rows. */
export async function lockUnitsOfQuotes(tx: DbExecutor, quoteIds: string[]): Promise<void> {
  if (quoteIds.length === 0) return;
  const rows = await tx
    .select({ unitId: reservation.inventoryUnitId })
    .from(reservation)
    .innerJoin(quoteLine, eq(quoteLine.id, reservation.quoteLineId))
    .where(and(inArray(quoteLine.quoteId, quoteIds), eq(reservation.state, "HELD")))
    .groupBy(reservation.inventoryUnitId);
  await lockUnitsInOrder(tx, rows.map((r) => r.unitId), false);
}

/**
 * Bounded sweep of due HELD rows anywhere. Same lock order as hold: units first (SKIP LOCKED, a hold holding a unit expires its
 * own due rows), then the rows (SKIP LOCKED), so the sweep never waits on a hold and cannot deadlock with one.
 */
export async function expireDueHeld(tx: DbExecutor, now: Date, limit: number): Promise<number> {
  const candidates = await tx
    .select({ unitId: reservation.inventoryUnitId })
    .from(reservation)
    .where(and(eq(reservation.state, "HELD"), lte(reservation.holdExpiresAt, now)))
    .orderBy(asc(reservation.holdExpiresAt), asc(reservation.id))
    .limit(limit);
  const locked = await lockUnitsInOrder(tx, [...new Set(candidates.map((c) => c.unitId))], true);
  if (locked.length === 0) return 0;
  const due = await tx
    .select({ id: reservation.id })
    .from(reservation)
    .where(and(inArray(reservation.inventoryUnitId, locked), eq(reservation.state, "HELD"), lte(reservation.holdExpiresAt, now)))
    .orderBy(asc(reservation.holdExpiresAt), asc(reservation.id))
    .limit(limit)
    .for("update", { skipLocked: true });
  if (due.length === 0) return 0;
  const rows = await tx
    .update(reservation)
    .set({ state: "EXPIRED", updatedAt: sql`now()`, version: sql`${reservation.version} + 1` })
    .where(inArray(reservation.id, due.map((d) => d.id)))
    .returning({ id: reservation.id });
  return rows.length;
}

/** Units with an active reservation overlapping the half open range. Expired rows are already EXPIRED when this runs under the unit locks. */
export async function busyUnitIds(tx: DbExecutor, unitIds: string[], startDate: string, endDate: string): Promise<Set<string>> {
  if (unitIds.length === 0) return new Set();
  const rows = await tx
    .select({ unitId: reservation.inventoryUnitId })
    .from(reservation)
    .where(
      and(
        inArray(reservation.inventoryUnitId, unitIds),
        inArray(reservation.state, ["HELD", "COMMITTED"]),
        sql`${reservation.startDate} < ${endDate}::date and ${reservation.endDate} > ${startDate}::date`,
      ),
    );
  return new Set(rows.map((r) => r.unitId));
}

export type NewHeld = { inventoryUnitId: string; quoteLineId: string; startDate: string; endDate: string; holdExpiresAt: Date };
export async function insertHeld(tx: DbExecutor, rows: NewHeld[]): Promise<void> {
  if (rows.length) await tx.insert(reservation).values(rows.map((r) => ({ ...r, state: "HELD" as const })));
}

/** The quote's HELD rows, locked, with their unit and line. */
export async function lockHeldForQuote(tx: DbExecutor, quoteId: string) {
  return tx
    .select({ id: reservation.id, quoteLineId: reservation.quoteLineId, unitId: reservation.inventoryUnitId, unitKey: inventoryUnit.unitKey, startDate: reservation.startDate, endDate: reservation.endDate, holdExpiresAt: reservation.holdExpiresAt })
    .from(reservation)
    .innerJoin(quoteLine, eq(quoteLine.id, reservation.quoteLineId))
    .innerJoin(inventoryUnit, eq(inventoryUnit.id, reservation.inventoryUnitId))
    .where(and(eq(quoteLine.quoteId, quoteId), eq(reservation.state, "HELD")))
    .orderBy(asc(reservation.id))
    .for("update", { of: reservation });
}

/** HELD to COMMITTED in place: same row, same dates, so there is no gap in which another hold could take the unit. */
export async function commitHeld(tx: DbExecutor, reservationId: string, bookingLineId: string): Promise<void> {
  await tx
    .update(reservation)
    .set({ state: "COMMITTED", bookingLineId, quoteLineId: null, holdExpiresAt: null, updatedAt: sql`now()`, version: sql`${reservation.version} + 1` })
    .where(and(eq(reservation.id, reservationId), eq(reservation.state, "HELD")));
}

export async function placementSchedules(tx: DbExecutor, ids: string[]) {
  if (ids.length === 0) return new Map<string, { format: string; capacity: number; operatingHoursSpec: unknown }>();
  const rows = await tx.select({ id: placement.id, format: placement.format, capacity: placement.capacity, operatingHoursSpec: placement.operatingHoursSpec }).from(placement).where(inArray(placement.id, ids));
  return new Map(rows.map((r) => [r.id, { format: r.format, capacity: r.capacity, operatingHoursSpec: r.operatingHoursSpec }]));
}

export async function findBookingByQuote(executor: DbExecutor, quoteId: string): Promise<BookingRow | null> {
  const [row] = await executor.select().from(booking).where(eq(booking.quoteId, quoteId)).limit(1);
  return row ?? null;
}

export async function insertBooking(tx: DbExecutor, values: typeof booking.$inferInsert): Promise<BookingRow> {
  const [row] = await tx.insert(booking).values(values).returning();
  if (!row) throw new Error("booking insert returned no row");
  return row;
}

export async function insertBookingLine(tx: DbExecutor, values: typeof bookingLine.$inferInsert): Promise<BookingLineRow> {
  const [row] = await tx.insert(bookingLine).values(values).returning();
  if (!row) throw new Error("booking line insert returned no row");
  return row;
}

export async function bookingLinesOf(executor: DbExecutor, bookingId: string) {
  return executor.select().from(bookingLine).where(eq(bookingLine.bookingId, bookingId)).orderBy(asc(bookingLine.startDate), asc(bookingLine.id));
}

export async function committedUnitKeys(executor: DbExecutor, bookingLineIds: string[]) {
  if (bookingLineIds.length === 0) return [];
  return executor
    .select({ bookingLineId: reservation.bookingLineId, unitKey: inventoryUnit.unitKey })
    .from(reservation)
    .innerJoin(inventoryUnit, eq(inventoryUnit.id, reservation.inventoryUnitId))
    .where(and(inArray(reservation.bookingLineId, bookingLineIds), eq(reservation.state, "COMMITTED")))
    .orderBy(asc(inventoryUnit.unitKey));
}

export type ReleaseSummary = { released: number; kept: number; split: number };

/**
 * Cancellation contract of the reservation module. Releases only the part of a booking's COMMITTED reservations that is on or after
 * `releaseFrom` (an Africa/Accra date). A range that straddles it is split: the elapsed part stays COMMITTED (shrunk in place) and the
 * future part becomes a RELEASED history row for the same booking line and unit. Rows are never deleted. Units are locked first in hold
 * order, then the rows, so this cannot deadlock with a hold. Released dates can be held again at once (the exclusion constraint only covers HELD and COMMITTED).
 */
export async function releaseFutureCommitments(tx: DbExecutor, bookingId: string, releaseFrom: string): Promise<ReleaseSummary> {
  const probe = await tx
    .select({ unitId: reservation.inventoryUnitId })
    .from(reservation)
    .innerJoin(bookingLine, eq(bookingLine.id, reservation.bookingLineId))
    .where(and(eq(bookingLine.bookingId, bookingId), eq(reservation.state, "COMMITTED")));
  await lockUnitsInOrder(tx, [...new Set(probe.map((p) => p.unitId))], false);
  const rows = await tx
    .select({ id: reservation.id, unitId: reservation.inventoryUnitId, bookingLineId: reservation.bookingLineId, startDate: reservation.startDate, endDate: reservation.endDate })
    .from(reservation)
    .innerJoin(bookingLine, eq(bookingLine.id, reservation.bookingLineId))
    .where(and(eq(bookingLine.bookingId, bookingId), eq(reservation.state, "COMMITTED")))
    .orderBy(asc(reservation.id))
    .for("update", { of: reservation });
  const summary: ReleaseSummary = { released: 0, kept: 0, split: 0 };
  for (const r of rows) {
    const { kept, released } = splitCommittedRange({ startDate: r.startDate, endDate: r.endDate }, releaseFrom);
    if (!released) {
      summary.kept++;
      continue;
    }
    if (!kept) {
      await tx.update(reservation).set({ state: "RELEASED", updatedAt: sql`now()`, version: sql`${reservation.version} + 1` }).where(eq(reservation.id, r.id));
      summary.released++;
      continue;
    }
    await tx.update(reservation).set({ endDate: kept.endDate, updatedAt: sql`now()`, version: sql`${reservation.version} + 1` }).where(eq(reservation.id, r.id));
    await tx.insert(reservation).values({ inventoryUnitId: r.unitId, bookingLineId: r.bookingLineId, startDate: released.startDate, endDate: released.endDate, state: "RELEASED" });
    summary.kept++;
    summary.released++;
    summary.split++;
  }
  return summary;
}
