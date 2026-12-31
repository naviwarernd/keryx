import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { placement } from "./catalog";
import { creativeVersion, fileAsset } from "./delivery";
import { staff, user } from "./identity";
import { lead } from "./leads";
import { organization } from "./tenancy";

/**
 * Release B (B1) commercial tables: quote, quote_line, booking, booking_line, invoice, payment_record.
 * Money is integer pesewas, currency GHS. Immutability triggers live in drizzle/0003.
 */

export const QUOTE_STATUSES = ["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN"] as const;
export const QUOTE_LINE_FORMATS = ["WALL", "SCREEN"] as const;
export const BOOKING_STATUSES = ["CONFIRMED", "SCHEDULED", "LIVE", "COMPLETED", "CANCELLED"] as const;
export const INVOICE_STATES = ["ISSUED", "VOID"] as const;
export const PAYMENT_METHODS = ["BANK", "MOMO"] as const;
export const PAYMENT_STATES = ["REPORTED", "VERIFIED", "REJECTED", "REVERSED"] as const;
export const ADJUSTMENT_KINDS = ["REFUND", "CREDIT"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const pesewas = (name: string) => bigint(name, { mode: "number" });

export const quote = pgTable(
  "quote",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id").references(() => lead.id, { onDelete: "restrict" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    reference: text("reference").notNull(),
    // Amendments create a new quote row (revision + 1) pointing at the one it replaces. Accepted totals never change.
    revision: integer("revision").notNull().default(1),
    supersedesQuoteId: uuid("supersedes_quote_id").references((): AnyPgColumn => quote.id, { onDelete: "restrict" }),
    status: text("status", { enum: QUOTE_STATUSES }).notNull().default("DRAFT"),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    conditional: boolean("conditional").notNull().default(false),
    currency: text("currency").notNull().default("GHS"),
    subtotalPesewas: pesewas("subtotal_pesewas").notNull(),
    taxPesewas: pesewas("tax_pesewas").notNull().default(0),
    totalPesewas: pesewas("total_pesewas").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: text("accepted_by").references(() => staff.userId, { onDelete: "restrict" }),
    // Private: the terms version and the written-acceptance proof (contract or evidence reference).
    termsVersion: text("terms_version"),
    contractRef: text("contract_ref"),
    // B4: when the written acceptance was received (distinct from the time an admin recorded it) and a PII-free note.
    acceptanceReceivedAt: timestamp("acceptance_received_at", { withTimezone: true }),
    acceptanceNote: text("acceptance_note"),
    // Hold length for this quote in hours. 48 is the documented proposal; the founder sets it per quote.
    holdDurationHours: integer("hold_duration_hours").notNull().default(48),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // DECLINED, WITHDRAWN and EXPIRED are closed states with a close time; DECLINED and WITHDRAWN also need a reason.
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedReason: text("closed_reason"),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("quote_reference_key").on(t.reference),
    index("quote_org_idx").on(t.organizationId, t.status),
    index("quote_lead_idx").on(t.leadId),
    // An amendment replaces at most one quote revision, so a revision chain never forks.
    uniqueIndex("quote_supersedes_key").on(t.supersedesQuoteId).where(sql`${t.supersedesQuoteId} is not null`),
    index("quote_validity_idx").on(t.validUntil).where(sql`${t.status} = 'SENT'`),
    check("quote_status_check", sql`${t.status} in (${inList(QUOTE_STATUSES)})`),
    check("quote_currency_check", sql`${t.currency} = 'GHS'`),
    check("quote_amounts_check", sql`${t.subtotalPesewas} >= 0 and ${t.taxPesewas} >= 0 and ${t.totalPesewas} = ${t.subtotalPesewas} + ${t.taxPesewas}`),
    check("quote_revision_check", sql`${t.revision} >= 1 and (${t.revision} = 1) = (${t.supersedesQuoteId} is null)`),
    check("quote_sent_validity_check", sql`${t.status} not in ('SENT', 'ACCEPTED') or ${t.validUntil} is not null`),
    // Acceptance is written proof recorded by an admin: time, recorder, terms version and evidence reference.
    check(
      "quote_accepted_check",
      sql`(${t.status} = 'ACCEPTED') = (${t.acceptedAt} is not null)
        and (${t.status} <> 'ACCEPTED' or (${t.acceptedBy} is not null and ${t.termsVersion} is not null and ${t.contractRef} is not null))`,
    ),
    check("quote_version_check", sql`${t.version} >= 1`),
    check("quote_hold_duration_check", sql`${t.holdDurationHours} between 1 and 720`),
    check(
      "quote_closed_check",
      sql`(${t.status} not in ('DRAFT', 'SENT', 'ACCEPTED') or ${t.closedAt} is null)
        and (${t.status} not in ('DECLINED', 'EXPIRED', 'WITHDRAWN') or ${t.closedAt} is not null)
        and (${t.status} not in ('DECLINED', 'WITHDRAWN') or (${t.closedReason} is not null and char_length(btrim(${t.closedReason})) > 0))`,
    ),
  ],
);

export const quoteLine = pgTable(
  "quote_line",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quote.id, { onDelete: "restrict" }),
    // Null only for a conditional prospect line (a service rule); a held line always names a placement.
    placementId: uuid("placement_id").references(() => placement.id, { onDelete: "restrict" }),
    format: text("format", { enum: QUOTE_LINE_FORMATS }).notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    quantity: integer("quantity").notNull().default(1),
    unitRatePesewas: pesewas("unit_rate_pesewas").notNull(),
    mediaPesewas: pesewas("media_pesewas").notNull(),
    productionPesewas: pesewas("production_pesewas").notNull().default(0),
    discountPesewas: pesewas("discount_pesewas").notNull().default(0),
    taxPesewas: pesewas("tax_pesewas").notNull().default(0),
    amountPesewas: pesewas("amount_pesewas").notNull(),
    currency: text("currency").notNull().default("GHS"),
    scopeSnapshot: jsonb("scope_snapshot").notNull(),
    allocationRationale: text("allocation_rationale"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("quote_line_quote_idx").on(t.quoteId),
    index("quote_line_placement_idx").on(t.placementId),
    check("quote_line_format_check", sql`${t.format} in (${inList(QUOTE_LINE_FORMATS)})`),
    check("quote_line_range_check", sql`${t.endDate} > ${t.startDate}`),
    check("quote_line_quantity_check", sql`${t.quantity} >= 1`),
    check(
      "quote_line_amounts_check",
      sql`${t.unitRatePesewas} >= 0 and ${t.mediaPesewas} >= 0 and ${t.productionPesewas} >= 0 and ${t.discountPesewas} >= 0 and ${t.taxPesewas} >= 0
        and ${t.amountPesewas} = ${t.mediaPesewas} + ${t.productionPesewas} - ${t.discountPesewas} + ${t.taxPesewas} and ${t.amountPesewas} >= 0`,
    ),
    check("quote_line_currency_check", sql`${t.currency} = 'GHS'`),
  ],
);

export const booking = pgTable(
  "booking",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quote.id, { onDelete: "restrict" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    reference: text("reference").notNull(),
    status: text("status", { enum: BOOKING_STATUSES }).notNull().default("CONFIRMED"),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    cancellationEffectiveAt: timestamp("cancellation_effective_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    // One booking per quote: concurrent acceptance of the same quote cannot create two bookings.
    uniqueIndex("booking_quote_key").on(t.quoteId),
    uniqueIndex("booking_reference_key").on(t.reference),
    index("booking_org_idx").on(t.organizationId, t.status),
    check("booking_status_check", sql`${t.status} in (${inList(BOOKING_STATUSES)})`),
    check("booking_range_check", sql`${t.endDate} > ${t.startDate}`),
    check(
      "booking_cancellation_check",
      sql`(${t.status} = 'CANCELLED' and ${t.cancelledAt} is not null and ${t.cancellationEffectiveAt} is not null and ${t.cancellationReason} is not null and char_length(btrim(${t.cancellationReason})) > 0)
        or (${t.status} <> 'CANCELLED' and ${t.cancelledAt} is null and ${t.cancellationEffectiveAt} is null and ${t.cancellationReason} is null)`,
    ),
    check("booking_version_check", sql`${t.version} >= 1`),
  ],
);

/** Snapshot of a confirmed quote line. Immutable after insert except `current_approved_creative_id` (trigger). */
export const bookingLine = pgTable(
  "booking_line",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    quoteLineId: uuid("quote_line_id")
      .notNull()
      .references(() => quoteLine.id, { onDelete: "restrict" }),
    placementId: uuid("placement_id")
      .notNull()
      .references(() => placement.id, { onDelete: "restrict" }),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    bookedQuantity: integer("booked_quantity").notNull(),
    unitRatePesewas: pesewas("unit_rate_pesewas").notNull(),
    mediaPesewas: pesewas("media_pesewas").notNull(),
    productionPesewas: pesewas("production_pesewas").notNull().default(0),
    discountPesewas: pesewas("discount_pesewas").notNull().default(0),
    taxPesewas: pesewas("tax_pesewas").notNull().default(0),
    amountPesewas: pesewas("amount_pesewas").notNull(),
    currency: text("currency").notNull().default("GHS"),
    // Schedule, loop and operating hours as agreed at confirmation.
    scheduleSnapshot: jsonb("schedule_snapshot").notNull(),
    currentApprovedCreativeId: uuid("current_approved_creative_id").references((): AnyPgColumn => creativeVersion.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("booking_line_quote_line_key").on(t.quoteLineId),
    // Lets creative_version prove its booking line belongs to the same booking (composite FK).
    unique("booking_line_id_booking_key").on(t.id, t.bookingId),
    index("booking_line_booking_idx").on(t.bookingId),
    index("booking_line_placement_idx").on(t.placementId),
    check("booking_line_range_check", sql`${t.endDate} > ${t.startDate}`),
    check("booking_line_quantity_check", sql`${t.bookedQuantity} >= 1`),
    check(
      "booking_line_amounts_check",
      sql`${t.unitRatePesewas} >= 0 and ${t.mediaPesewas} >= 0 and ${t.productionPesewas} >= 0 and ${t.discountPesewas} >= 0 and ${t.taxPesewas} >= 0
        and ${t.amountPesewas} = ${t.mediaPesewas} + ${t.productionPesewas} - ${t.discountPesewas} + ${t.taxPesewas} and ${t.amountPesewas} >= 0`,
    ),
    check("booking_line_currency_check", sql`${t.currency} = 'GHS'`),
  ],
);

export const invoice = pgTable(
  "invoice",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    reference: text("reference").notNull(),
    termsSnapshot: jsonb("terms_snapshot").notNull(),
    taxSnapshot: jsonb("tax_snapshot").notNull(),
    subtotalPesewas: pesewas("subtotal_pesewas").notNull(),
    taxPesewas: pesewas("tax_pesewas").notNull().default(0),
    totalPesewas: pesewas("total_pesewas").notNull(),
    currency: text("currency").notNull().default("GHS"),
    state: text("state", { enum: INVOICE_STATES }).notNull().default("ISSUED"),
    fileAssetId: uuid("file_asset_id").references(() => fileAsset.id, { onDelete: "restrict" }),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    issuedBy: text("issued_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidReason: text("void_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("invoice_reference_key").on(t.reference),
    index("invoice_booking_idx").on(t.bookingId),
    // B5: at most one live invoice per booking. A VOID invoice may be followed by a reissue.
    uniqueIndex("invoice_booking_issued_key").on(t.bookingId).where(sql`${t.state} = 'ISSUED'`),
    check("invoice_state_check", sql`${t.state} in (${inList(INVOICE_STATES)})`),
    check("invoice_currency_check", sql`${t.currency} = 'GHS'`),
    check("invoice_amounts_check", sql`${t.subtotalPesewas} >= 0 and ${t.taxPesewas} >= 0 and ${t.totalPesewas} = ${t.subtotalPesewas} + ${t.taxPesewas}`),
    check(
      "invoice_void_check",
      sql`(${t.state} = 'VOID' and ${t.voidedAt} is not null and ${t.voidReason} is not null and char_length(btrim(${t.voidReason})) > 0)
        or (${t.state} = 'ISSUED' and ${t.voidedAt} is null and ${t.voidReason} is null)`,
    ),
    check("invoice_version_check", sql`${t.version} >= 1`),
  ],
);

export const paymentRecord = pgTable(
  "payment_record",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "restrict" }),
    method: text("method", { enum: PAYMENT_METHODS }).notNull(),
    // Bank name or mobile money network, and the payer-visible reference as reported. No card data or receipts.
    provider: text("provider").notNull(),
    reference: text("reference").notNull(),
    // Upper-cased, trimmed form computed by the service; uniqueness is enforced on it.
    normalizedReference: text("normalized_reference").notNull(),
    amountPesewas: pesewas("amount_pesewas").notNull(),
    currency: text("currency").notNull().default("GHS"),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
    reportedBy: text("reported_by").references(() => user.id, { onDelete: "restrict" }),
    verifiedBy: text("verified_by").references(() => staff.userId, { onDelete: "restrict" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    decisionReason: text("decision_reason"),
    // B5: reference text of the cleared-funds evidence (for example a statement line or mobile money confirmation id). Required to verify.
    clearanceRef: text("clearance_ref"),
    reversedBy: text("reversed_by").references(() => staff.userId, { onDelete: "restrict" }),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    state: text("state", { enum: PAYMENT_STATES }).notNull().default("REPORTED"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    // A reference can be used once per method and provider. A REJECTED report frees its reference for a corrected re-report.
    uniqueIndex("payment_record_reference_key")
      .on(t.method, sql`upper(btrim(${t.provider}))`, t.normalizedReference)
      .where(sql`${t.state} <> 'REJECTED'`),
    index("payment_record_invoice_idx").on(t.invoiceId, t.state),
    check("payment_record_method_check", sql`${t.method} in (${inList(PAYMENT_METHODS)})`),
    check("payment_record_state_check", sql`${t.state} in (${inList(PAYMENT_STATES)})`),
    check("payment_record_currency_check", sql`${t.currency} = 'GHS'`),
    check("payment_record_amount_check", sql`${t.amountPesewas} > 0`),
    check("payment_record_provider_check", sql`char_length(btrim(${t.provider})) > 0`),
    check("payment_record_reference_check", sql`char_length(btrim(${t.reference})) > 0 and char_length(${t.normalizedReference}) > 0 and ${t.normalizedReference} = upper(btrim(${t.normalizedReference}))`),
    check("payment_record_verified_check", sql`${t.state} not in ('VERIFIED', 'REVERSED') or (${t.verifiedBy} is not null and ${t.verifiedAt} is not null)`),
    check(
      "payment_record_reason_check",
      sql`${t.state} not in ('REJECTED', 'REVERSED') or (${t.decisionReason} is not null and char_length(btrim(${t.decisionReason})) > 0)`,
    ),
    check("payment_record_version_check", sql`${t.version} >= 1`),
    check(
      "payment_record_clearance_check",
      sql`${t.state} not in ('VERIFIED', 'REVERSED') or (${t.clearanceRef} is not null and char_length(btrim(${t.clearanceRef})) > 0)`,
    ),
    check("payment_record_reversal_check", sql`(${t.state} = 'REVERSED') = (${t.reversedBy} is not null and ${t.reversedAt} is not null) and (${t.reversedBy} is null) = (${t.reversedAt} is null)`),
  ],
);

/**
 * B5: refunds and credits are distinct, append-only records linked to the VERIFIED payment they reduce. They never edit the payment.
 * No money moves in the system: this records the founder's decision and the external reference. Immutable (trigger in drizzle/0006).
 */
export const paymentAdjustment = pgTable(
  "payment_adjustment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "restrict" }),
    paymentRecordId: uuid("payment_record_id")
      .notNull()
      .references(() => paymentRecord.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: ADJUSTMENT_KINDS }).notNull(),
    amountPesewas: pesewas("amount_pesewas").notNull(),
    currency: text("currency").notNull().default("GHS"),
    reason: text("reason").notNull(),
    // Free text identifier of the external refund or credit note. Never audited.
    externalRef: text("external_ref"),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("payment_adjustment_invoice_idx").on(t.invoiceId),
    index("payment_adjustment_payment_idx").on(t.paymentRecordId),
    check("payment_adjustment_kind_check", sql`${t.kind} in (${inList(ADJUSTMENT_KINDS)})`),
    check("payment_adjustment_amount_check", sql`${t.amountPesewas} > 0`),
    check("payment_adjustment_currency_check", sql`${t.currency} = 'GHS'`),
    check("payment_adjustment_reason_check", sql`char_length(btrim(${t.reason})) > 0`),
  ],
);
