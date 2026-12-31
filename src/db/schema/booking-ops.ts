import { sql } from "drizzle-orm";
import { bigint, check, date, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { booking } from "./commercial";
import { staff } from "./identity";

/**
 * Release B (B5) booking operations: the schedule readiness record, the audited manual gate records (creative approved,
 * report or evidence exception), the activation confirmation and the cancellation record. All additive (migration 0007).
 * The gate, activation and cancellation records are append-only (triggers in drizzle/0007).
 */

export const GATE_KINDS = ["CREATIVE_APPROVED", "REPORT_EVIDENCE"] as const;
export const GATE_RECORD_KINDS = ["MANUAL_RECORD", "EXCEPTION"] as const;
export const FINANCIAL_HANDLINGS = ["NO_REFUND_DUE", "REFUND_REQUIRED", "CREDIT"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/** Free text schedule readiness (the CMS arrives in B8). One row per booking, updated in place under the booking version. */
export const bookingSchedule = pgTable(
  "booking_schedule",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    operatingWindow: text("operating_window").notNull(),
    loopDescription: text("loop_description"),
    deviceReference: text("device_reference").notNull(),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("booking_schedule_booking_key").on(t.bookingId),
    check("booking_schedule_window_check", sql`char_length(btrim(${t.operatingWindow})) > 0`),
    check("booking_schedule_device_check", sql`char_length(btrim(${t.deviceReference})) > 0`),
    check("booking_schedule_version_check", sql`${t.version} >= 1`),
  ],
);

/** Append-only manual stand-ins for the B6 creative approval and the B9 report or evidence approval. Reason required. */
export const bookingGateRecord = pgTable(
  "booking_gate_record",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    gate: text("gate", { enum: GATE_KINDS }).notNull(),
    kind: text("kind", { enum: GATE_RECORD_KINDS }).notNull(),
    reason: text("reason").notNull(),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("booking_gate_record_booking_idx").on(t.bookingId, t.gate),
    check("booking_gate_record_gate_check", sql`${t.gate} in (${inList(GATE_KINDS)})`),
    check("booking_gate_record_kind_check", sql`${t.kind} in (${inList(GATE_RECORD_KINDS)})`),
    check("booking_gate_record_pair_check", sql`(${t.gate} = 'CREATIVE_APPROVED' and ${t.kind} = 'MANUAL_RECORD') or (${t.gate} = 'REPORT_EVIDENCE' and ${t.kind} = 'EXCEPTION')`),
    check("booking_gate_record_reason_check", sql`char_length(btrim(${t.reason})) > 0`),
  ],
);

/** The explicit activation confirmation: actual time, who confirmed and the evidence note. One per booking. */
export const bookingActivation = pgTable(
  "booking_activation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    activatedAt: timestamp("activated_at", { withTimezone: true }).notNull(),
    confirmedBy: text("confirmed_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    evidenceNote: text("evidence_note").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("booking_activation_booking_key").on(t.bookingId), check("booking_activation_note_check", sql`char_length(btrim(${t.evidenceNote})) > 0`)],
);

/** Cancellation record: explicit financial handling and what the reservation release did. One per booking. */
export const bookingCancellation = pgTable(
  "booking_cancellation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    financialHandling: text("financial_handling", { enum: FINANCIAL_HANDLINGS }).notNull(),
    // Required (above zero) for REFUND_REQUIRED and CREDIT, absent for NO_REFUND_DUE. A decision record: money moves only by payment_adjustment.
    amountPesewas: bigint("amount_pesewas", { mode: "number" }),
    // First date released (Africa/Accra). Dates before it stay committed.
    releaseFrom: date("release_from", { mode: "string" }).notNull(),
    releasedReservations: integer("released_reservations").notNull(),
    keptReservations: integer("kept_reservations").notNull(),
    cancelledBy: text("cancelled_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("booking_cancellation_booking_key").on(t.bookingId),
    check("booking_cancellation_handling_check", sql`${t.financialHandling} in (${inList(FINANCIAL_HANDLINGS)})`),
    check(
      "booking_cancellation_amount_check",
      sql`(${t.financialHandling} = 'NO_REFUND_DUE' and ${t.amountPesewas} is null) or (${t.financialHandling} <> 'NO_REFUND_DUE' and ${t.amountPesewas} is not null and ${t.amountPesewas} > 0)`,
    ),
    check("booking_cancellation_reason_check", sql`char_length(btrim(${t.reason})) > 0`),
    check("booking_cancellation_counts_check", sql`${t.releasedReservations} >= 0 and ${t.keptReservations} >= 0`),
  ],
);
