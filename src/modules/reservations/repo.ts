import "server-only";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, bookingLine, inventoryUnit, placement, quoteLine, reservation } from "@/db/schema";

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

/** Bounded sweep of due HELD rows anywhere. SKIP LOCKED so concurrent sweeps and holds never wait on each other. */
export async function expireDueHeld(tx: DbExecutor, now: Date, limit: number): Promise<number> {
  const due = await tx
    .select({ id: reservation.id })
    .from(reservation)
    .where(and(eq(reservation.state, "HELD"), lte(reservation.holdExpiresAt, now)))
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
