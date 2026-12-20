import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { bookingLine, quoteLine } from "./commercial";
import { placement } from "./catalog";

/**
 * Release B (B1) inventory. The database, not the UI, arbitrates availability: the active-reservation
 * exclusion constraint and the sellable-unit trigger live in drizzle/0003 (drizzle-kit cannot express them).
 * Dates are whole local dates (Africa/Accra), half-open [start, end).
 */

export const INVENTORY_OPERATIONAL_STATES = ["ACTIVE", "PAUSED", "RETIRED"] as const;
export const RESERVATION_STATES = ["HELD", "COMMITTED", "RELEASED", "EXPIRED"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const inventoryUnit = pgTable(
  "inventory_unit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    placementId: uuid("placement_id")
      .notNull()
      .references(() => placement.id, { onDelete: "restrict" }),
    // WALL-1 for a wall, PAID-01..08 for sellable screen slots, HOST-01/02 for reserved non-sellable host units.
    unitKey: text("unit_key").notNull(),
    sellable: boolean("sellable").notNull().default(true),
    activeFrom: date("active_from", { mode: "string" }),
    activeTo: date("active_to", { mode: "string" }),
    operationalState: text("operational_state", { enum: INVENTORY_OPERATIONAL_STATES }).notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("inventory_unit_placement_key_key").on(t.placementId, t.unitKey),
    index("inventory_unit_placement_idx").on(t.placementId, t.sellable),
    check("inventory_unit_key_format_check", sql`${t.unitKey} ~ '^(WALL|PAID|HOST)-[0-9]{1,2}$'`),
    // Host units are never sold, whatever else is set.
    check("inventory_unit_host_not_sellable_check", sql`${t.unitKey} !~ '^HOST-' or ${t.sellable} = false`),
    check("inventory_unit_state_check", sql`${t.operationalState} in (${inList(INVENTORY_OPERATIONAL_STATES)})`),
    check("inventory_unit_active_range_check", sql`${t.activeFrom} is null or ${t.activeTo} is null or ${t.activeTo} > ${t.activeFrom}`),
    check("inventory_unit_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * HELD owns a quote line (and expires), COMMITTED owns a booking line. Released and expired rows are history.
 * The exclusion constraint `reservation_active_exclusion` (migration 0003) stops overlapping active rows per unit.
 */
export const reservation = pgTable(
  "reservation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    inventoryUnitId: uuid("inventory_unit_id")
      .notNull()
      .references(() => inventoryUnit.id, { onDelete: "restrict" }),
    quoteLineId: uuid("quote_line_id").references(() => quoteLine.id, { onDelete: "restrict" }),
    bookingLineId: uuid("booking_line_id").references(() => bookingLine.id, { onDelete: "restrict" }),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    state: text("state", { enum: RESERVATION_STATES }).notNull(),
    holdExpiresAt: timestamp("hold_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    index("reservation_unit_idx").on(t.inventoryUnitId, t.state),
    index("reservation_quote_line_idx").on(t.quoteLineId),
    index("reservation_booking_line_idx").on(t.bookingLineId),
    index("reservation_hold_expiry_idx").on(t.holdExpiresAt).where(sql`${t.state} = 'HELD'`),
    uniqueIndex("reservation_held_line_unit_key").on(t.quoteLineId, t.inventoryUnitId).where(sql`${t.state} = 'HELD'`),
    uniqueIndex("reservation_committed_line_unit_key").on(t.bookingLineId, t.inventoryUnitId).where(sql`${t.state} = 'COMMITTED'`),
    check("reservation_state_check", sql`${t.state} in (${inList(RESERVATION_STATES)})`),
    // Owner columns. HELD owns a quote line and expires; COMMITTED owns a booking line; history rows keep one owner.
    check(
      "reservation_owner_check",
      sql`(${t.state} = 'HELD' and ${t.quoteLineId} is not null and ${t.bookingLineId} is null and ${t.holdExpiresAt} is not null)
        or (${t.state} = 'COMMITTED' and ${t.bookingLineId} is not null and ${t.quoteLineId} is null and ${t.holdExpiresAt} is null)
        or (${t.state} = 'RELEASED' and num_nonnulls(${t.quoteLineId}, ${t.bookingLineId}) = 1)
        or (${t.state} = 'EXPIRED' and ${t.quoteLineId} is not null and ${t.bookingLineId} is null)`,
    ),
    check("reservation_version_check", sql`${t.version} >= 1`),
  ],
);
