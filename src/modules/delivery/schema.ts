import { z } from "zod";
import { parseAccraDate } from "@/modules/catalog/dates";
import { isValidTimeZone } from "./import";
import { timeToSeconds } from "./metrics";
import { IMPORT_FORMATS, IMPORT_LIMITS, IMPORT_MODES } from "./types";

/** Request shapes for the delivery API (Release B9). Strict objects: unknown keys are errors. */
const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Use a valid id");
const version = z.number().int().min(1).max(2_000_000_000);
const instant = z.iso.datetime({ offset: true, message: "Use an ISO date and time with a time zone" });
const day = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && parseAccraDate(v) !== null, "Use a real date as YYYY-MM-DD");
const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const sourceSystem = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "Use letters, digits, dot, dash or underscore (max 64)");
const columnName = text(100, "Enter the column or field name");

export const mappingSchema = z
  .strictObject({
    sourceSystem,
    columns: z.strictObject({
      eventId: columnName,
      deviceRef: columnName,
      creativeRef: columnName,
      startedAt: columnName,
      completedAt: columnName.optional(),
      duration: columnName.optional(),
      outcome: columnName.optional(),
    }),
    time: z.strictObject({
      format: z.enum(["ISO8601", "EPOCH_SECONDS", "EPOCH_MILLIS", "LOCAL_DATETIME"]),
      timezone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "Use UTC or a valid IANA time zone such as Africa/Accra"),
    }),
    durationUnit: z.enum(["SECONDS", "MILLISECONDS"]),
    completedValues: z.array(text(100, "Enter an outcome value")).max(20),
    assumeAllCompleted: z.boolean(),
  })
  .superRefine((m, ctx) => {
    const names = Object.values(m.columns).filter((v): v is string => typeof v === "string");
    if (new Set(names).size !== names.length) ctx.addIssue({ code: "custom", path: ["columns"], message: "Each field must map to a different column" });
    if (!m.columns.completedAt && !m.columns.duration) ctx.addIssue({ code: "custom", path: ["columns", "duration"], message: "Map a completion time or a duration column" });
    if (m.columns.outcome && m.completedValues.length === 0) ctx.addIssue({ code: "custom", path: ["completedValues"], message: "List the outcome values that mean a completed play" });
    if (!m.columns.outcome && !m.assumeAllCompleted) ctx.addIssue({ code: "custom", path: ["assumeAllCompleted"], message: "Map an outcome column, or confirm that the export lists completed plays only" });
    if (!m.columns.outcome && m.completedValues.length > 0) ctx.addIssue({ code: "custom", path: ["completedValues"], message: "Completed values need an outcome column" });
  });

export const coverageSchema = z
  .strictObject({
    start: instant,
    end: instant,
    gaps: z.array(z.strictObject({ from: instant, to: instant, note: z.string().trim().max(300).optional() })).max(IMPORT_LIMITS.maxGaps),
    deviceRefs: z.array(text(200, "Enter a device reference")).max(IMPORT_LIMITS.maxDevices),
  })
  .superRefine((c, ctx) => {
    const start = Date.parse(c.start);
    const end = Date.parse(c.end);
    if (!(end > start)) ctx.addIssue({ code: "custom", path: ["end"], message: "The coverage end must be after its start" });
    c.gaps.forEach((g, i) => {
      const from = Date.parse(g.from);
      const to = Date.parse(g.to);
      if (!(to > from)) ctx.addIssue({ code: "custom", path: ["gaps", i, "to"], message: "The gap end must be after its start" });
      else if (from < start || to > end) ctx.addIssue({ code: "custom", path: ["gaps", i, "from"], message: "A gap must lie inside the declared coverage" });
    });
  });

export const importRequestSchema = z.strictObject({
  mode: z.enum(IMPORT_MODES),
  format: z.enum(IMPORT_FORMATS),
  content: z.string().min(1, "Paste or upload the export").max(IMPORT_LIMITS.maxBytes * 2),
  mapping: mappingSchema,
  coverage: coverageSchema,
  previewToken: z.string().regex(/^[0-9a-f]{64}$/, "Use the token from the dry run").optional(),
});
export type ImportRequest = z.infer<typeof importRequestSchema>;

export const listBatchesSchema = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(50) });

// ---------------------------------------------------------------- mappings

export const createMappingSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("DEVICE"), sourceSystem, deviceRef: text(200, "Enter the device reference"), placementId: uuid }),
  z.strictObject({ kind: z.literal("CREATIVE"), sourceSystem, vendorCreativeId: text(200, "Enter the vendor creative or playlist id"), creativeVersionId: uuid }),
]);
export const deactivateMappingSchema = z.strictObject({ kind: z.enum(["DEVICE", "CREATIVE"]) });

// ---------------------------------------------------------------- evidence

export const WALL_EVIDENCE_KINDS = ["WALL_POSTED", "WALL_INSPECTION", "WALL_REMOVED"] as const;
/** Controlled list for how the location of the photographed wall was verified. */
export const LOCATION_METHODS = ["ON_SITE_VISIT", "GPS_METADATA_CHECKED", "HOST_CONFIRMED", "LANDMARK_MATCHED_TO_SITE_RECORD", "OTHER_DOCUMENTED"] as const;

export const evidenceUploadTokenSchema = z.strictObject({ bookingLineId: uuid, mime: z.string().min(1).max(100), sizeBytes: z.number().int().positive().max(10 * 1024 * 1024) });

export const recordEvidenceSchema = z.strictObject({
  assetId: uuid,
  bookingLineId: uuid,
  kind: z.enum(WALL_EVIDENCE_KINDS),
  capturedAt: instant,
  locationVerificationMethod: z.enum(LOCATION_METHODS),
  // The photo shows no identifiable bystanders, or the recorder holds the right to keep it (rights and bystanders acknowledgement).
  rightsAcknowledged: z.literal(true, { error: "Confirm the photo may be kept and shows no identifiable bystanders without rights" }),
});

export const reviewEvidenceSchema = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("ACCEPT"), expectedVersion: version }),
  z.strictObject({ decision: z.literal("REJECT"), expectedVersion: version, reason: text(500, "Give a reason") }),
]);

// ---------------------------------------------------------------- reports

const windowSchema = z.strictObject({ startDate: day, endDate: day, startTime: z.string().refine((v) => timeToSeconds(v) !== null, "Use HH:MM"), endTime: z.string().refine((v) => timeToSeconds(v) !== null, "Use HH:MM (24:00 allowed)") });

export const createReportSchema = z
  .strictObject({
    periodStart: day,
    periodEnd: day,
    loopSeconds: z.number().int().min(1).max(86_400).nullable().optional(),
    operatingWindows: z.array(windowSchema).max(20).default([]),
    vendorAggregate: z.strictObject({ plays: z.number().int().min(0).max(1_000_000_000), method: text(300, "Describe how the vendor counted"), coverageNote: text(300, "Describe what the aggregate covers") }).nullable().optional(),
  })
  .superRefine((r, ctx) => {
    if (!(r.periodEnd > r.periodStart)) ctx.addIssue({ code: "custom", path: ["periodEnd"], message: "The period end must be after its start" });
    r.operatingWindows.forEach((w, i) => {
      if (!(w.endDate > w.startDate)) ctx.addIssue({ code: "custom", path: ["operatingWindows", i, "endDate"], message: "The window end date must be after its start date" });
      if (!(timeToSeconds(w.endTime)! > timeToSeconds(w.startTime)!)) ctx.addIssue({ code: "custom", path: ["operatingWindows", i, "endTime"], message: "The window must end after it starts on the same day" });
      r.operatingWindows.forEach((o, j) => {
        if (j > i && o.startDate < w.endDate && w.startDate < o.endDate) ctx.addIssue({ code: "custom", path: ["operatingWindows", j, "startDate"], message: "Operating windows must not overlap" });
      });
    });
  });
export type CreateReportInput = z.infer<typeof createReportSchema>;

export const publishReportSchema = z.strictObject({ expectedVersion: version });
