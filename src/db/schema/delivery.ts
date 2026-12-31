import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { placement, site } from "./catalog";
import { booking, bookingLine } from "./commercial";
import { staff, user } from "./identity";
import { organization } from "./tenancy";

/**
 * Release B (B1) creative, file, delivery, evidence, incident, report and settlement tables.
 * Published reports and creative bytes are immutable (triggers in drizzle/0003).
 */

export const FILE_CATEGORIES = ["CREATIVE", "EVIDENCE", "INVOICE", "REPORT", "CONTRACT", "OTHER"] as const;
export const FILE_ACCESS = ["PRIVATE", "PUBLIC"] as const;
export const FILE_STATUSES = ["UPLOADING", "QUARANTINED", "VERIFIED", "REJECTED"] as const;
export const SCAN_STATUSES = ["NOT_SCANNED", "CLEAN", "INFECTED", "ERROR"] as const;
export const CREATIVE_STATUSES = ["UPLOADED", "QUARANTINED", "IN_REVIEW", "APPROVED", "REJECTED", "SUPERSEDED"] as const;
export const DELIVERY_OUTCOMES = ["COMPLETED", "PARTIAL", "FAILED", "SKIPPED"] as const;
export const EVIDENCE_KINDS = ["WALL_POSTED", "WALL_INSPECTION", "WALL_REMOVED", "SCREEN_REPORT"] as const;
export const EVIDENCE_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;
export const INCIDENT_STATES = ["OPEN", "RESOLVED"] as const;
export const INCIDENT_DECISIONS = ["NONE", "MAKEGOOD", "CREDIT"] as const;
export const REPORT_STATUSES = ["DRAFT", "APPROVED", "PUBLISHED"] as const;
export const SETTLEMENT_STATUSES = ["DRAFT", "APPROVED", "PAID"] as const;
export const PAYOUT_METHODS = ["BANK", "MOMO"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
const pesewas = (name: string) => bigint(name, { mode: "number" });
const SHA256 = "^[0-9a-f]{64}$";

/** Opaque storage key; the filename and content type from the client are never trusted. */
export const fileAsset = pgTable(
  "file_asset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null for private admin assets.
    organizationId: uuid("organization_id").references(() => organization.id, { onDelete: "restrict" }),
    category: text("category", { enum: FILE_CATEGORIES }).notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256"),
    access: text("access", { enum: FILE_ACCESS }).notNull().default("PRIVATE"),
    status: text("status", { enum: FILE_STATUSES }).notNull().default("UPLOADING"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    // B6 malware scan gate. NOT_SCANNED blocks VERIFIED unless an admin override with a reason is recorded (ADR 0010).
    scanStatus: text("scan_status", { enum: SCAN_STATUSES }).notNull().default("NOT_SCANNED"),
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
    scanEngine: text("scan_engine"),
    scanOverrideBy: text("scan_override_by").references(() => staff.userId, { onDelete: "restrict" }),
    scanOverrideAt: timestamp("scan_override_at", { withTimezone: true }),
    scanOverrideReason: text("scan_override_reason"),
    // B6: the booking (and optional line) the upload token was requested for. Completion must match both (ADR 0010). Null for non-creative and pre-binding rows.
    bookingId: uuid("booking_id").references(() => booking.id, { onDelete: "restrict" }),
    bookingLineId: uuid("booking_line_id").references(() => bookingLine.id, { onDelete: "restrict" }),
    // Failed or quarantined uploads become purgeable at this time (configured retention, awaiting founder approval).
    retentionUntil: timestamp("retention_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("file_asset_storage_key_key").on(t.storageKey),
    index("file_asset_org_idx").on(t.organizationId, t.category),
    check("file_asset_category_check", sql`${t.category} in (${inList(FILE_CATEGORIES)})`),
    check("file_asset_access_check", sql`${t.access} in (${inList(FILE_ACCESS)})`),
    check("file_asset_status_check", sql`${t.status} in (${inList(FILE_STATUSES)})`),
    check("file_asset_size_check", sql`${t.sizeBytes} > 0`),
    check("file_asset_key_check", sql`char_length(${t.storageKey}) > 0 and char_length(btrim(${t.mime})) > 0`),
    check("file_asset_sha256_check", sql`${t.sha256} is null or ${t.sha256} ~ '${sql.raw(SHA256)}'`),
    check("file_asset_verified_check", sql`${t.status} <> 'VERIFIED' or (${t.verifiedAt} is not null and ${t.sha256} is not null)`),
    check("file_asset_scan_status_check", sql`${t.scanStatus} in (${inList(SCAN_STATUSES)})`),
    check("file_asset_scan_override_check", sql`(${t.scanOverrideAt} is null and ${t.scanOverrideBy} is null and ${t.scanOverrideReason} is null) or (${t.scanOverrideAt} is not null and ${t.scanOverrideBy} is not null and ${t.scanOverrideReason} is not null and char_length(btrim(${t.scanOverrideReason})) > 0)`),
    // No creative bytes are VERIFIED without a clean scan or an audited override.
    check("file_asset_scan_gate_check", sql`${t.category} <> 'CREATIVE' or ${t.status} <> 'VERIFIED' or ${t.scanStatus} = 'CLEAN' or ${t.scanOverrideAt} is not null`),
    index("file_asset_retention_idx").on(t.retentionUntil).where(sql`${t.retentionUntil} is not null`),
  ],
);

/** Immutable bytes: file, hash, mime and dimensions never change; only the review fields do (trigger). */
export const creativeVersion = pgTable(
  "creative_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    bookingLineId: uuid("booking_line_id"),
    versionNo: integer("version_no").notNull(),
    fileAssetId: uuid("file_asset_id")
      .notNull()
      .references(() => fileAsset.id, { onDelete: "restrict" }),
    sha256: text("sha256").notNull(),
    mime: text("mime").notNull(),
    widthPx: integer("width_px"),
    heightPx: integer("height_px"),
    durationMs: integer("duration_ms"),
    status: text("status", { enum: CREATIVE_STATUSES }).notNull().default("UPLOADED"),
    uploadedBy: text("uploaded_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    decisionBy: text("decision_by").references(() => staff.userId, { onDelete: "restrict" }),
    decisionAt: timestamp("decision_at", { withTimezone: true }),
    rejectionReason: text("rejection_reason"),
    rightsAckAt: timestamp("rights_ack_at", { withTimezone: true }),
    // Private: regulatory clearance reference where one applies.
    regulatoryClearanceRef: text("regulatory_clearance_ref"),
    // Version of the rights acknowledgement text the advertiser accepted at upload.
    rightsAckTextVersion: text("rights_ack_text_version"),
    // Creative validity end (retention arithmetic); the bytes are purged only after this and the retention period.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    // version_no is unique per scope: the booking when no line is given, otherwise the booking line.
    uniqueIndex("creative_version_scope_key").on(t.bookingId, sql`coalesce(${t.bookingLineId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.versionNo),
    // A line, when given, must belong to the same booking (composite FK, ignored when the line is null).
    foreignKey({
      name: "creative_version_line_booking_fk",
      columns: [t.bookingLineId, t.bookingId],
      foreignColumns: [bookingLine.id, bookingLine.bookingId],
    }).onDelete("restrict"),
    index("creative_version_booking_idx").on(t.bookingId, t.status),
    index("creative_version_line_idx").on(t.bookingLineId),
    index("creative_version_file_idx").on(t.fileAssetId),
    check("creative_version_status_check", sql`${t.status} in (${inList(CREATIVE_STATUSES)})`),
    check("creative_version_no_check", sql`${t.versionNo} >= 1`),
    check("creative_version_sha256_check", sql`${t.sha256} ~ '${sql.raw(SHA256)}'`),
    check("creative_version_dimensions_check", sql`(${t.widthPx} is null or ${t.widthPx} > 0) and (${t.heightPx} is null or ${t.heightPx} > 0) and (${t.durationMs} is null or ${t.durationMs} > 0)`),
    check("creative_version_decision_check", sql`${t.status} not in ('APPROVED', 'REJECTED') or (${t.decisionBy} is not null and ${t.decisionAt} is not null)`),
    check("creative_version_approved_rights_check", sql`${t.status} <> 'APPROVED' or ${t.rightsAckAt} is not null`),
    check("creative_version_rejection_check", sql`${t.status} <> 'REJECTED' or (${t.rejectionReason} is not null and char_length(btrim(${t.rejectionReason})) > 0)`),
    check("creative_version_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * Device play log. `booking_line_id` and `creative_version_id` are null until an event is matched to an
 * authorized booking line; only completed, matched, validated plays count (a service rule). Rows are not
 * made append-only here because docs/03 leaves correction and retention policy open.
 */
export const deliveryEvent = pgTable(
  "delivery_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceSystem: text("source_system").notNull(),
    deviceRef: text("device_ref").notNull(),
    externalEventId: text("external_event_id").notNull(),
    placementId: uuid("placement_id")
      .notNull()
      .references(() => placement.id, { onDelete: "restrict" }),
    bookingLineId: uuid("booking_line_id").references(() => bookingLine.id, { onDelete: "restrict" }),
    creativeVersionId: uuid("creative_version_id").references(() => creativeVersion.id, { onDelete: "restrict" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    outcome: text("outcome", { enum: DELIVERY_OUTCOMES }).notNull(),
    ingestionBatchId: text("ingestion_batch_id").notNull(),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("delivery_event_source_key").on(t.sourceSystem, t.deviceRef, t.externalEventId),
    index("delivery_event_line_idx").on(t.bookingLineId, t.startedAt),
    index("delivery_event_placement_idx").on(t.placementId, t.startedAt),
    index("delivery_event_batch_idx").on(t.ingestionBatchId),
    check("delivery_event_outcome_check", sql`${t.outcome} in (${inList(DELIVERY_OUTCOMES)})`),
    check("delivery_event_ids_check", sql`char_length(btrim(${t.sourceSystem})) > 0 and char_length(btrim(${t.deviceRef})) > 0 and char_length(btrim(${t.externalEventId})) > 0`),
    check("delivery_event_duration_check", sql`${t.durationMs} is null or ${t.durationMs} >= 0`),
    check("delivery_event_times_check", sql`${t.completedAt} is null or ${t.completedAt} >= ${t.startedAt}`),
    check("delivery_event_completed_check", sql`${t.outcome} <> 'COMPLETED' or (${t.completedAt} is not null and ${t.durationMs} is not null)`),
    check("delivery_event_match_check", sql`${t.creativeVersionId} is null or ${t.bookingLineId} is not null`),
  ],
);

export const evidence = pgTable(
  "evidence",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingLineId: uuid("booking_line_id")
      .notNull()
      .references(() => bookingLine.id, { onDelete: "restrict" }),
    fileAssetId: uuid("file_asset_id")
      .notNull()
      .references(() => fileAsset.id, { onDelete: "restrict" }),
    kind: text("kind", { enum: EVIDENCE_KINDS }).notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    locationVerificationMethod: text("location_verification_method").notNull(),
    status: text("status", { enum: EVIDENCE_STATUSES }).notNull().default("PENDING"),
    reviewedBy: text("reviewed_by").references(() => staff.userId, { onDelete: "restrict" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    // B9: reviewer reason for a rejection, and the recorder's rights and identifiable-bystanders acknowledgement.
    rejectionReason: text("rejection_reason"),
    rightsAckAt: timestamp("rights_ack_at", { withTimezone: true }),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("evidence_file_asset_key").on(t.fileAssetId),
    check("evidence_rejection_check", sql`(${t.status} = 'REJECTED') = (${t.rejectionReason} is not null and char_length(btrim(${t.rejectionReason})) > 0)`),
    index("evidence_line_idx").on(t.bookingLineId, t.kind),
    check("evidence_kind_check", sql`${t.kind} in (${inList(EVIDENCE_KINDS)})`),
    check("evidence_status_check", sql`${t.status} in (${inList(EVIDENCE_STATUSES)})`),
    check("evidence_method_check", sql`char_length(btrim(${t.locationVerificationMethod})) > 0`),
    check("evidence_reviewed_check", sql`${t.status} = 'PENDING' or (${t.reviewedBy} is not null and ${t.reviewedAt} is not null)`),
    check("evidence_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * B9 screen log ingestion. One row per applied import: the CMS-agnostic mapping the admin chose, the file hash, row counts and the coverage the
 * admin declared from the vendor export. `batch_key` is the preview token (sha256 of file, mapping and coverage), unique so a rerun or a concurrent
 * apply of the same input is a no-op. delivery_event.ingestion_batch_id holds this id as text (kept as text: B1 shipped it so).
 */
export const ingestionBatch = pgTable(
  "ingestion_batch",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchKey: text("batch_key").notNull(),
    sourceSystem: text("source_system").notNull(),
    fileSha256: text("file_sha256").notNull(),
    format: text("format", { enum: ["CSV", "JSON"] }).notNull(),
    mapping: jsonb("mapping").notNull(),
    rowsParsed: integer("rows_parsed").notNull(),
    rowsInserted: integer("rows_inserted").notNull(),
    rowsDuplicate: integer("rows_duplicate").notNull(),
    rowsRejected: integer("rows_rejected").notNull(),
    rejectCounts: jsonb("reject_counts").notNull(),
    coverageStart: timestamp("coverage_start", { withTimezone: true }).notNull(),
    coverageEnd: timestamp("coverage_end", { withTimezone: true }).notNull(),
    knownGaps: jsonb("known_gaps").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ingestion_batch_key_key").on(t.batchKey),
    index("ingestion_batch_created_idx").on(t.createdAt),
    check("ingestion_batch_format_check", sql`${t.format} in ('CSV', 'JSON')`),
    check("ingestion_batch_sha256_check", sql`${t.fileSha256} ~ '${sql.raw(SHA256)}' and ${t.batchKey} ~ '${sql.raw(SHA256)}'`),
    check("ingestion_batch_source_check", sql`char_length(btrim(${t.sourceSystem})) > 0`),
    check("ingestion_batch_counts_check", sql`${t.rowsParsed} >= 0 and ${t.rowsInserted} >= 0 and ${t.rowsDuplicate} >= 0 and ${t.rowsRejected} >= 0 and ${t.rowsInserted} + ${t.rowsDuplicate} + ${t.rowsRejected} <= ${t.rowsParsed}`),
    check("ingestion_batch_coverage_check", sql`${t.coverageEnd} > ${t.coverageStart}`),
  ],
);

/** Admin-managed mapping of a vendor device id to a placement. Free text identifiers; no integration. At most one active mapping per device. */
export const deliveryDeviceMap = pgTable(
  "delivery_device_map",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceSystem: text("source_system").notNull(),
    deviceRef: text("device_ref").notNull(),
    placementId: uuid("placement_id")
      .notNull()
      .references(() => placement.id, { onDelete: "restrict" }),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("delivery_device_map_active_key").on(t.sourceSystem, t.deviceRef).where(sql`${t.active}`),
    index("delivery_device_map_placement_idx").on(t.placementId),
    check("delivery_device_map_ids_check", sql`char_length(btrim(${t.sourceSystem})) > 0 and char_length(btrim(${t.deviceRef})) > 0`),
    check("delivery_device_map_active_check", sql`${t.active} = (${t.deactivatedAt} is null)`),
  ],
);

/** Admin-managed mapping of a vendor creative or playlist id to the approved creative_version it shows. At most one active mapping per vendor id. */
export const deliveryCreativeMap = pgTable(
  "delivery_creative_map",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceSystem: text("source_system").notNull(),
    vendorCreativeId: text("vendor_creative_id").notNull(),
    creativeVersionId: uuid("creative_version_id")
      .notNull()
      .references(() => creativeVersion.id, { onDelete: "restrict" }),
    active: boolean("active").notNull().default(true),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("delivery_creative_map_active_key").on(t.sourceSystem, t.vendorCreativeId).where(sql`${t.active}`),
    index("delivery_creative_map_version_idx").on(t.creativeVersionId),
    check("delivery_creative_map_ids_check", sql`char_length(btrim(${t.sourceSystem})) > 0 and char_length(btrim(${t.vendorCreativeId})) > 0`),
    check("delivery_creative_map_active_check", sql`${t.active} = (${t.deactivatedAt} is null)`),
  ],
);

/**
 * Declared log coverage per booking line and device, written when a batch is applied: the interval the admin declared from the vendor export,
 * clipped to the booking line. Known gaps stay on the batch. Never inferred from the presence or absence of events.
 */
export const deliveryCoverage = pgTable(
  "delivery_coverage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ingestionBatchId: uuid("ingestion_batch_id")
      .notNull()
      .references(() => ingestionBatch.id, { onDelete: "restrict" }),
    bookingLineId: uuid("booking_line_id")
      .notNull()
      .references(() => bookingLine.id, { onDelete: "restrict" }),
    deviceRef: text("device_ref").notNull(),
    coveredFrom: timestamp("covered_from", { withTimezone: true }).notNull(),
    coveredTo: timestamp("covered_to", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("delivery_coverage_key").on(t.ingestionBatchId, t.bookingLineId, t.deviceRef),
    index("delivery_coverage_line_idx").on(t.bookingLineId, t.deviceRef),
    check("delivery_coverage_range_check", sql`${t.coveredTo} > ${t.coveredFrom} and char_length(btrim(${t.deviceRef})) > 0`),
  ],
);

export const incident = pgTable(
  "incident",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    placementId: uuid("placement_id")
      .notNull()
      .references(() => placement.id, { onDelete: "restrict" }),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    cause: text("cause").notNull(),
    // Contract interval affected by the incident (UTC instants).
    affectedFrom: timestamp("affected_from", { withTimezone: true }),
    affectedTo: timestamp("affected_to", { withTimezone: true }),
    state: text("state", { enum: INCIDENT_STATES }).notNull().default("OPEN"),
    response: text("response"),
    makegoodDecision: text("makegood_decision", { enum: INCIDENT_DECISIONS }),
    decidedBy: text("decided_by").references(() => staff.userId, { onDelete: "restrict" }),
    // B5: who resolved it.
    resolvedBy: text("resolved_by").references(() => staff.userId, { onDelete: "restrict" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    index("incident_placement_idx").on(t.placementId, t.state),
    check("incident_state_check", sql`${t.state} in (${inList(INCIDENT_STATES)})`),
    check("incident_decision_check", sql`${t.makegoodDecision} is null or ${t.makegoodDecision} in (${inList(INCIDENT_DECISIONS)})`),
    check("incident_cause_check", sql`char_length(btrim(${t.cause})) > 0`),
    check("incident_affected_check", sql`${t.affectedFrom} is null or ${t.affectedTo} is null or ${t.affectedTo} > ${t.affectedFrom}`),
    check(
      "incident_resolved_check",
      sql`(${t.state} = 'OPEN' and ${t.resolvedAt} is null) or (${t.state} = 'RESOLVED' and ${t.resolvedAt} is not null and ${t.resolvedAt} >= ${t.openedAt})`,
    ),
    check("incident_decision_by_check", sql`${t.makegoodDecision} is null or ${t.decidedBy} is not null`),
    check("incident_version_check", sql`${t.version} >= 1`),
  ],
);

/** `revision` is the report revision (docs/03 "version"); `version` is the optimistic-lock counter as elsewhere. */
export const report = pgTable(
  "report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => booking.id, { onDelete: "restrict" }),
    revision: integer("revision").notNull().default(1),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull().defaultNow(),
    sourceCoverage: jsonb("source_coverage").notNull(),
    metricsSnapshot: jsonb("metrics_snapshot").notNull(),
    status: text("status", { enum: REPORT_STATUSES }).notNull().default("DRAFT"),
    fileAssetId: uuid("file_asset_id").references(() => fileAsset.id, { onDelete: "restrict" }),
    approvedBy: text("approved_by").references(() => staff.userId, { onDelete: "restrict" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    publishedBy: text("published_by").references(() => staff.userId, { onDelete: "restrict" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("report_booking_period_revision_key").on(t.bookingId, t.periodStart, t.periodEnd, t.revision),
    index("report_booking_idx").on(t.bookingId, t.status),
    check("report_status_check", sql`${t.status} in (${inList(REPORT_STATUSES)})`),
    check("report_revision_check", sql`${t.revision} >= 1`),
    check("report_period_check", sql`${t.periodEnd} > ${t.periodStart}`),
    check(
      "report_status_fields_check",
      sql`(${t.status} = 'DRAFT' and ${t.publishedAt} is null)
        or (${t.status} = 'APPROVED' and ${t.approvedBy} is not null and ${t.approvedAt} is not null and ${t.publishedAt} is null)
        or (${t.status} = 'PUBLISHED' and ${t.approvedBy} is not null and ${t.approvedAt} is not null and ${t.publishedBy} is not null and ${t.publishedAt} is not null)`,
    ),
    check("report_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * B10: the founder-entered host agreement snapshot for one site. There is no default share anywhere in the code.
 * Append-only: a change is a new version row (trigger in drizzle/0012), so an agreement used by an approved statement can never be edited.
 * `effective_to` is exclusive and date-only (Africa/Accra); null means open ended.
 */
export const hostAgreement = pgTable(
  "host_agreement",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "restrict" }),
    version: integer("version").notNull(),
    shareBps: integer("share_bps").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    effectiveTo: date("effective_to", { mode: "string" }),
    // Free text: the agreement reference and when it was signed. Software never verifies a signature.
    agreementReference: text("agreement_reference").notNull(),
    signedOn: text("signed_on").notNull(),
    // The founder's explicit confirmation that a signed agreement exists. An unsigned record blocks approval.
    signedConfirmed: boolean("signed_confirmed").notNull().default(false),
    allocationMethod: text("allocation_method").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("host_agreement_site_version_key").on(t.siteId, t.version),
    check("host_agreement_version_check", sql`${t.version} >= 1`),
    check("host_agreement_share_check", sql`${t.shareBps} between 0 and 10000`),
    check("host_agreement_range_check", sql`${t.effectiveTo} is null or ${t.effectiveTo} > ${t.effectiveFrom}`),
    check("host_agreement_text_check", sql`char_length(btrim(${t.agreementReference})) > 0 and char_length(btrim(${t.signedOn})) > 0 and char_length(btrim(${t.allocationMethod})) > 0`),
  ],
);

export const settlement = pgTable(
  "settlement",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    siteId: uuid("site_id")
      .notNull()
      .references(() => site.id, { onDelete: "restrict" }),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    revision: integer("revision").notNull().default(1),
    // Contract share snapshot in basis points (10000 = 100%).
    shareBps: integer("share_bps").notNull(),
    // Attributable verified media receipts net of refunds; tax and production are excluded.
    attributableReceiptsPesewas: pesewas("attributable_receipts_pesewas").notNull(),
    allocationMethod: text("allocation_method").notNull(),
    amountDuePesewas: pesewas("amount_due_pesewas").notNull(),
    status: text("status", { enum: SETTLEMENT_STATUSES }).notNull().default("DRAFT"),
    manualPaidRef: text("manual_paid_ref"),
    approvedBy: text("approved_by").references(() => staff.userId, { onDelete: "restrict" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    // B10: agreement used, the previous revision this one corrects, and the frozen calculation.
    hostAgreementId: uuid("host_agreement_id").references(() => hostAgreement.id, { onDelete: "restrict" }),
    supersedesId: uuid("supersedes_id").references((): AnyPgColumn => settlement.id, { onDelete: "restrict" }),
    inputHash: text("input_hash"),
    calculatorVersion: text("calculator_version"),
    // Full calculator output (inputs, line breakdown, reconciliation). Payment references are masked to the last 4 characters.
    snapshot: jsonb("snapshot"),
    createdBy: text("created_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("settlement_site_period_revision_key").on(t.siteId, t.periodStart, t.periodEnd, t.revision),
    index("settlement_status_idx").on(t.status),
    check("settlement_status_check", sql`${t.status} in (${inList(SETTLEMENT_STATUSES)})`),
    check("settlement_revision_check", sql`${t.revision} >= 1`),
    check("settlement_period_check", sql`${t.periodEnd} > ${t.periodStart}`),
    check("settlement_share_check", sql`${t.shareBps} between 0 and 10000`),
    check("settlement_amounts_check", sql`${t.attributableReceiptsPesewas} >= 0 and ${t.amountDuePesewas} >= 0 and ${t.amountDuePesewas} <= ${t.attributableReceiptsPesewas}`),
    check("settlement_method_check", sql`char_length(btrim(${t.allocationMethod})) > 0`),
    check(
      "settlement_status_fields_check",
      sql`(${t.status} = 'DRAFT' and ${t.paidAt} is null and ${t.manualPaidRef} is null)
        or (${t.status} = 'APPROVED' and ${t.approvedBy} is not null and ${t.approvedAt} is not null and ${t.paidAt} is null and ${t.manualPaidRef} is null)
        or (${t.status} = 'PAID' and ${t.approvedBy} is not null and ${t.approvedAt} is not null and ${t.paidAt} is not null and ${t.manualPaidRef} is not null and char_length(btrim(${t.manualPaidRef})) > 0)`,
    ),
    check("settlement_version_check", sql`${t.version} >= 1`),
    // A frozen statement always carries its agreement, calculation and hash. Rows from before B10 (no agreement) are DRAFT-only history.
    check(
      "settlement_frozen_check",
      sql`${t.status} = 'DRAFT' or (${t.hostAgreementId} is not null and ${t.inputHash} is not null and ${t.calculatorVersion} is not null and ${t.snapshot} is not null)`,
    ),
    check("settlement_hash_check", sql`${t.inputHash} is null or ${t.inputHash} ~ '${sql.raw(SHA256)}'`),
  ],
);

/**
 * B10: the manual record that a host payout was made outside this system. No transfer or integration exists.
 * Append-only (trigger in drizzle/0012). One per settlement.
 */
export const settlementPayout = pgTable(
  "settlement_payout",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    settlementId: uuid("settlement_id")
      .notNull()
      .references(() => settlement.id, { onDelete: "restrict" }),
    method: text("method", { enum: PAYOUT_METHODS }).notNull(),
    // Free text bank or mobile money reference. Never audited or logged.
    externalReference: text("external_reference").notNull(),
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    amountPesewas: pesewas("amount_pesewas").notNull(),
    // Required (non blank) when the amount differs from the approved amount; null otherwise.
    partialReason: text("partial_reason"),
    recordedBy: text("recorded_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("settlement_payout_settlement_key").on(t.settlementId),
    check("settlement_payout_method_check", sql`${t.method} in (${inList(PAYOUT_METHODS)})`),
    check("settlement_payout_amount_check", sql`${t.amountPesewas} > 0`),
    check("settlement_payout_reference_check", sql`char_length(btrim(${t.externalReference})) > 0`),
    check("settlement_payout_reason_check", sql`${t.partialReason} is null or char_length(btrim(${t.partialReason})) > 0`),
  ],
);
