import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { staff } from "./identity";

export const LIFECYCLES = ["DRAFT", "READY", "PAUSED", "ARCHIVED"] as const;
export const PLACEMENT_FORMATS = ["WALL", "SCREEN"] as const;
export const READINESS_REQUIREMENTS = [
  "RIGHTS",
  "OWNER_AUTHORITY",
  "MMDA_APPROVAL",
  "ROAD_CLEARANCE",
  "SAFETY",
  "INSURANCE",
  "MEDIA_ASSET",
  "SPECS",
  "OTHER",
] as const;
export const READINESS_STATUSES = ["PENDING", "VERIFIED", "NOT_REQUIRED", "EXPIRED", "REVOKED"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const site = pgTable(
  "site",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    internalName: text("internal_name").notNull(),
    publicTitle: text("public_title").notNull(),
    slug: text("slug").notNull(),
    typeContext: text("type_context").notNull(),
    area: text("area").notNull(),
    city: text("city").notNull(),
    // Private fields: never exposed by public read models.
    privateAddress: text("private_address"),
    privateContact: text("private_contact"),
    publicAddress: text("public_address"),
    latitude: doublePrecision("latitude"),
    longitude: doublePrecision("longitude"),
    state: text("state", { enum: LIFECYCLES }).notNull().default("DRAFT"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    agreementStatus: text("agreement_status"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("site_slug_key").on(t.slug),
    index("site_state_idx").on(t.state),
    check("site_state_check", sql`${t.state} in (${inList(LIFECYCLES)})`),
    check("site_slug_format_check", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("site_lat_lng_pair_check", sql`(${t.latitude} is null) = (${t.longitude} is null)`),
    check(
      "site_lat_lng_range_check",
      sql`(${t.latitude} is null or ${t.latitude} between -90 and 90) and (${t.longitude} is null or ${t.longitude} between -180 and 180)`,
    ),
    check("site_published_state_check", sql`${t.publishedAt} is null or ${t.state} in ('READY', 'PAUSED', 'ARCHIVED')`),
    check("site_version_check", sql`${t.version} >= 1`),
  ],
);

export const placement = pgTable(
  "placement",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "restrict" }),
    publicSlug: text("public_slug").notNull(),
    format: text("format", { enum: PLACEMENT_FORMATS }).notNull(),
    publicTitle: text("public_title").notNull(),
    publicSummary: text("public_summary"),
    photoAssetRef: text("photo_asset_ref"),
    widthMm: integer("width_mm"),
    heightMm: integer("height_mm"),
    resolutionWidthPx: integer("resolution_width_px"),
    resolutionHeightPx: integer("resolution_height_px"),
    orientation: text("orientation", { enum: ["LANDSCAPE", "PORTRAIT"] }),
    operatingHoursSpec: jsonb("operating_hours_spec"),
    capacity: integer("capacity").notNull(),
    creativeSpecPublic: text("creative_spec_public"),
    pricePesewas: integer("price_pesewas"),
    pricePublishApproved: boolean("price_publish_approved").notNull().default(false),
    currency: text("currency").notNull().default("GHS"),
    state: text("state", { enum: LIFECYCLES }).notNull().default("DRAFT"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    readinessVerifiedAt: timestamp("readiness_verified_at", { withTimezone: true }),
    readinessValidUntil: timestamp("readiness_valid_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("placement_public_slug_key").on(t.publicSlug),
    index("placement_site_idx").on(t.siteId),
    index("placement_state_idx").on(t.state, t.format),
    check("placement_format_check", sql`${t.format} in (${inList(PLACEMENT_FORMATS)})`),
    check("placement_state_check", sql`${t.state} in (${inList(LIFECYCLES)})`),
    check("placement_slug_format_check", sql`${t.publicSlug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    check("placement_capacity_check", sql`${t.capacity} >= 0`),
    check("placement_wall_capacity_check", sql`${t.format} <> 'WALL' or ${t.capacity} = 1`),
    check("placement_price_check", sql`${t.pricePesewas} is null or ${t.pricePesewas} >= 0`),
    check("placement_currency_check", sql`${t.currency} = 'GHS'`),
    check(
      "placement_price_approval_check",
      sql`${t.pricePublishApproved} = false or ${t.pricePesewas} is not null`,
    ),
    check(
      "placement_dimensions_check",
      sql`(${t.widthMm} is null or ${t.widthMm} > 0) and (${t.heightMm} is null or ${t.heightMm} > 0) and (${t.resolutionWidthPx} is null or ${t.resolutionWidthPx} > 0) and (${t.resolutionHeightPx} is null or ${t.resolutionHeightPx} > 0)`,
    ),
    // Format specific fields: walls are described in millimetres, screens by resolution, orientation and hours.
    check(
      "placement_format_fields_check",
      sql`(${t.format} = 'WALL' and ${t.resolutionWidthPx} is null and ${t.resolutionHeightPx} is null) or (${t.format} = 'SCREEN' and ${t.widthMm} is null and ${t.heightMm} is null)`,
    ),
    // A READY placement must have complete specs (walls: both sides; screens: resolution, orientation, hours).
    check(
      "placement_ready_specs_check",
      sql`${t.state} <> 'READY' or (
        (${t.format} = 'WALL' and ${t.widthMm} is not null and ${t.heightMm} is not null)
        or (${t.format} = 'SCREEN' and ${t.resolutionWidthPx} is not null and ${t.resolutionHeightPx} is not null and ${t.orientation} is not null and ${t.operatingHoursSpec} is not null)
      )`,
    ),
    check("placement_published_state_check", sql`${t.publishedAt} is null or ${t.state} in ('READY', 'PAUSED', 'ARCHIVED')`),
    check("placement_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * Readiness history. A partial unique index allows one current (non-REVOKED/EXPIRED) row per
 * site, placement and requirement; superseded rows remain as history. A site-level record has a null
 * placement, so uniqueness uses coalesce to a nil UUID.
 */
export const readinessRecord = pgTable(
  "readiness_record",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "restrict" }),
    placementId: uuid("placement_id").references(() => placement.id, { onDelete: "restrict" }),
    requirementType: text("requirement_type", { enum: READINESS_REQUIREMENTS }).notNull(),
    status: text("status", { enum: READINESS_STATUSES }).notNull().default("PENDING"),
    privateReference: text("private_reference"),
    privateNotes: text("private_notes"),
    notRequiredReason: text("not_required_reason"),
    verifiedBy: text("verified_by").references(() => staff.userId, { onDelete: "restrict" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    noExpiry: boolean("no_expiry").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    index("readiness_site_idx").on(t.siteId),
    index("readiness_placement_idx").on(t.placementId),
    index("readiness_expiry_idx").on(t.validUntil),
    uniqueIndex("readiness_current_key")
      .on(t.siteId, sql`coalesce(${t.placementId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.requirementType)
      .where(sql`${t.status} in ('PENDING', 'VERIFIED', 'NOT_REQUIRED')`),
    check("readiness_requirement_check", sql`${t.requirementType} in (${inList(READINESS_REQUIREMENTS)})`),
    check("readiness_status_check", sql`${t.status} in (${inList(READINESS_STATUSES)})`),
    // NOT_REQUIRED must be explicit with a recorded reason, never a default.
    check(
      "readiness_not_required_reason_check",
      sql`${t.status} <> 'NOT_REQUIRED' or (${t.notRequiredReason} is not null and char_length(btrim(${t.notRequiredReason})) > 0)`,
    ),
    // VERIFIED needs a verifier and time, and either an expiry or an explicit no_expiry flag (fail closed).
    check(
      "readiness_verified_check",
      sql`${t.status} <> 'VERIFIED' or (${t.verifiedBy} is not null and ${t.verifiedAt} is not null and (${t.validUntil} is not null or ${t.noExpiry}))`,
    ),
    check("readiness_no_expiry_check", sql`not ${t.noExpiry} or ${t.validUntil} is null`),
    check("readiness_version_check", sql`${t.version} >= 1`),
  ],
);

/** Singleton row (id = 1). Holds admin-managed public values only; no credentials. */
export const publicSettings = pgTable(
  "public_settings",
  {
    id: integer("id").primaryKey().default(1),
    contactEmail: text("contact_email"),
    contactWhatsapp: text("contact_whatsapp"),
    allowPriceDisplay: boolean("allow_price_display").notNull().default(false),
    founderContent: text("founder_content"),
    termsVersion: text("terms_version"),
    updatedBy: text("updated_by").references(() => staff.userId, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [check("public_settings_singleton_check", sql`${t.id} = 1`)],
);
