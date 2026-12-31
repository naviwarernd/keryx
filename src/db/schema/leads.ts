import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { staff } from "./identity";
import { placement } from "./catalog";
import { booking } from "./commercial";

import {
  AUTHORITY_CLAIMS,
  BUDGET_RANGES,
  CHANNELS,
  HOST_TYPES,
  LEAD_SOURCES,
  LEAD_STATES,
  LEAD_TYPES,
  PRODUCT_INTERESTS,
} from "../../modules/leads/constants";

// Re-exported so existing imports keep working. The values live in a client-safe module.
export { AUTHORITY_CLAIMS, BUDGET_RANGES, CHANNELS, HOST_TYPES, LEAD_SOURCES, LEAD_STATES, LEAD_TYPES, PRODUCT_INTERESTS };

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * Public lead. `reference`, `type`, consent and source fields are immutable after insert
 * (enforced by trigger `lead_immutable_fields`, see the custom migration).
 */
export const lead = pgTable(
  "lead",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reference: text("reference").notNull(),
    type: text("type", { enum: LEAD_TYPES }).notNull(),
    state: text("state", { enum: LEAD_STATES }).notNull().default("NEW"),
    stateReason: text("state_reason"),
    name: text("name").notNull(),
    organization: text("organization").notNull(),
    normalizedEmail: text("normalized_email"),
    phoneE164: text("phone_e164"),
    channelPreference: text("channel_preference", { enum: CHANNELS }),
    productInterest: text("product_interest", { enum: PRODUCT_INTERESTS }),
    area: text("area"),
    placementId: uuid("placement_id").references(() => placement.id, { onDelete: "restrict" }),
    requestedStart: date("requested_start", { mode: "string" }),
    requestedEnd: date("requested_end", { mode: "string" }),
    budgetRange: text("budget_range", { enum: BUDGET_RANGES }),
    brief: text("brief"),
    hostType: text("host_type", { enum: HOST_TYPES }),
    venueCategory: text("venue_category"),
    equipmentHoursDescription: text("equipment_hours_description"),
    authorityClaim: text("authority_claim", { enum: AUTHORITY_CLAIMS }),
    // B7: how an authenticated member created the lead and the booking it renews. Null for public form leads. Immutable (trigger).
    source: text("source", { enum: LEAD_SOURCES }),
    sourceBookingId: uuid("source_booking_id").references((): AnyPgColumn => booking.id, { onDelete: "restrict" }),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    consentVersion: text("consent_version").notNull(),
    consentAckAt: timestamp("consent_ack_at", { withTimezone: true }).notNull(),
    marketingOptInAt: timestamp("marketing_opt_in_at", { withTimezone: true }),
    assignedStaffId: text("assigned_staff_id").references(() => staff.userId, { onDelete: "set null" }),
    followUpAt: timestamp("follow_up_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("lead_reference_key").on(t.reference),
    index("lead_inbox_idx").on(t.state, t.type, t.createdAt),
    index("lead_normalized_email_idx").on(t.normalizedEmail),
    index("lead_assigned_staff_idx").on(t.assignedStaffId),
    index("lead_placement_idx").on(t.placementId),
    index("lead_source_booking_idx").on(t.sourceBookingId).where(sql`${t.sourceBookingId} is not null`),
    check("lead_source_check", sql`(${t.source} is null) = (${t.sourceBookingId} is null) and (${t.source} is null or ${t.source} = 'portal_renewal')`),
    check("lead_type_check", sql`${t.type} in (${inList(LEAD_TYPES)})`),
    check("lead_state_check", sql`${t.state} in (${inList(LEAD_STATES)})`),
    check("lead_channel_check", sql`${t.channelPreference} is null or ${t.channelPreference} in (${inList(CHANNELS)})`),
    check("lead_interest_check", sql`${t.productInterest} is null or ${t.productInterest} in (${inList(PRODUCT_INTERESTS)})`),
    check("lead_budget_check", sql`${t.budgetRange} is null or ${t.budgetRange} in (${inList(BUDGET_RANGES)})`),
    check("lead_host_type_check", sql`${t.hostType} is null or ${t.hostType} in (${inList(HOST_TYPES)})`),
    check("lead_authority_check", sql`${t.authorityClaim} is null or ${t.authorityClaim} in (${inList(AUTHORITY_CLAIMS)})`),
    check("lead_contact_check", sql`${t.normalizedEmail} is not null or ${t.phoneE164} is not null`),
    check("lead_phone_format_check", sql`${t.phoneE164} is null or ${t.phoneE164} ~ '^[+][1-9][0-9]{7,14}$'`),
    check(
      "lead_dates_check",
      sql`(${t.requestedStart} is null and ${t.requestedEnd} is null) or (${t.requestedStart} is not null and ${t.requestedEnd} is not null and ${t.requestedEnd} > ${t.requestedStart})`,
    ),
    check("lead_reference_format_check", sql`${t.reference} ~ '^KX-[A-Z0-9]{8}$'`),
    check("lead_brief_length_check", sql`${t.brief} is null or char_length(${t.brief}) <= 1500`),
    check("lead_version_check", sql`${t.version} >= 1`),
  ],
);

/** Append-only (trigger `lead_note_append_only`). */
export const leadNote = pgTable(
  "lead_note",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => lead.id, { onDelete: "restrict" }),
    authorStaffId: text("author_staff_id")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("lead_note_lead_idx").on(t.leadId, t.createdAt),
    check("lead_note_body_check", sql`char_length(${t.body}) between 1 and 4000`),
  ],
);
