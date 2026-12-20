import { z } from "zod";
import { LIFECYCLES, PLACEMENT_FORMATS, READINESS_REQUIREMENTS } from "@/db/schema/catalog";
import { zodFields } from "@/modules/leads/admin-schema";
import { parseAccraDate } from "./dates";
import { MAX_REASON_LENGTH } from "./constants";

export { zodFields };

const slug = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens");
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().optional();
const version = z.number().int().min(1).max(2_000_000_000);
const positiveInt = z.number().int().min(1).max(1_000_000);

/**
 * Photo references are paths under public/ and never URLs: a fixed folder, lowercase segments, an image
 * extension, no dots-only segments, no traversal, no scheme.
 */
const PHOTO_REF = /^placements\/[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*\.(jpg|jpeg|png|webp|avif)$/;
export const isValidPhotoRef = (ref: string): boolean => ref.length <= 200 && PHOTO_REF.test(ref);
const photoRef = z.string().trim().refine(isValidPhotoRef, "Use a path like placements/<name>.jpg under public/");

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
/** Operating hours are recorded as given by the host. No hours are ever assumed. */
export const operatingHoursSchema = z.strictObject({
  summary: text(200),
  windows: z
    .array(z.strictObject({ days: z.array(z.enum(DAYS)).min(1).max(7), opens: z.string().regex(TIME), closes: z.string().regex(TIME) }))
    .max(14)
    .optional(),
});

const latLng = (v: { latitude?: number | null; longitude?: number | null }) =>
  (v.latitude === undefined) === (v.longitude === undefined) && (v.latitude === null) === (v.longitude === null);

const siteFields = {
  internalName: text(120),
  publicTitle: text(120),
  slug,
  typeContext: text(80),
  area: text(80),
  city: text(80),
  privateAddress: optionalText(300),
  privateContact: optionalText(300),
  publicAddress: optionalText(200),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  agreementStatus: optionalText(80),
};

export const siteCreateSchema = z.strictObject(siteFields).refine(latLng, { message: "Provide both latitude and longitude, or neither", path: ["latitude"] });
export const siteUpdateSchema = z
  .strictObject({
    expectedVersion: version,
    internalName: siteFields.internalName.optional(),
    publicTitle: siteFields.publicTitle.optional(),
    slug: siteFields.slug.optional(),
    typeContext: siteFields.typeContext.optional(),
    area: siteFields.area.optional(),
    city: siteFields.city.optional(),
    privateAddress: siteFields.privateAddress,
    privateContact: siteFields.privateContact,
    publicAddress: siteFields.publicAddress,
    latitude: siteFields.latitude,
    longitude: siteFields.longitude,
    agreementStatus: siteFields.agreementStatus,
  })
  .refine(latLng, { message: "Provide both latitude and longitude, or neither", path: ["latitude"] })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), { message: "Provide at least one change", path: ["publicTitle"] });

const placementFields = {
  publicTitle: text(120),
  publicSummary: optionalText(600),
  photoAssetRef: photoRef.nullable(),
  widthMm: positiveInt.nullable(),
  heightMm: positiveInt.nullable(),
  resolutionWidthPx: positiveInt.nullable(),
  resolutionHeightPx: positiveInt.nullable(),
  orientation: z.enum(["LANDSCAPE", "PORTRAIT"]).nullable(),
  operatingHoursSpec: operatingHoursSchema.nullable(),
  capacity: z.number().int().min(0).max(10_000),
  creativeSpecPublic: optionalText(600),
  pricePesewas: z.number().int().min(0).max(2_000_000_000).nullable(),
  pricePublishApproved: z.boolean(),
};

type FormatShape = { format?: (typeof PLACEMENT_FORMATS)[number]; widthMm?: number | null; heightMm?: number | null; resolutionWidthPx?: number | null; resolutionHeightPx?: number | null; orientation?: string | null; operatingHoursSpec?: unknown; capacity?: number };

/** Format specific shape: walls use millimetres and capacity 1, screens use pixels, orientation and hours. */
function formatIssues(v: FormatShape): Array<[string, string]> {
  const issues: Array<[string, string]> = [];
  if (v.format === "WALL") {
    if (v.resolutionWidthPx != null || v.resolutionHeightPx != null) issues.push(["resolutionWidthPx", "Walls are described in millimetres, not pixels"]);
    if (v.orientation != null) issues.push(["orientation", "Orientation applies to screens only"]);
    if (v.operatingHoursSpec != null) issues.push(["operatingHoursSpec", "Operating hours apply to screens only"]);
    if (v.capacity !== undefined && v.capacity !== 1) issues.push(["capacity", "A wall has a capacity of 1"]);
  }
  if (v.format === "SCREEN") {
    if (v.widthMm != null || v.heightMm != null) issues.push(["widthMm", "Screens are described by resolution, not millimetres"]);
  }
  return issues;
}

export const placementCreateSchema = z
  .strictObject({
    format: z.enum(PLACEMENT_FORMATS),
    publicSlug: slug,
    publicTitle: placementFields.publicTitle,
    publicSummary: placementFields.publicSummary,
    photoAssetRef: placementFields.photoAssetRef.optional(),
    widthMm: placementFields.widthMm.optional(),
    heightMm: placementFields.heightMm.optional(),
    resolutionWidthPx: placementFields.resolutionWidthPx.optional(),
    resolutionHeightPx: placementFields.resolutionHeightPx.optional(),
    orientation: placementFields.orientation.optional(),
    operatingHoursSpec: placementFields.operatingHoursSpec.optional(),
    // Required for screens: the actual approved screen count. Walls are always 1.
    capacity: placementFields.capacity.optional(),
    creativeSpecPublic: placementFields.creativeSpecPublic,
    pricePesewas: placementFields.pricePesewas.optional(),
    pricePublishApproved: placementFields.pricePublishApproved.optional(),
  })
  .superRefine((v, ctx) => {
    for (const [path, message] of formatIssues(v)) ctx.addIssue({ code: "custom", path: [path], message });
    if (v.format === "SCREEN" && v.capacity === undefined) ctx.addIssue({ code: "custom", path: ["capacity"], message: "Enter the approved number of screens" });
    if (v.pricePublishApproved && v.pricePesewas == null) ctx.addIssue({ code: "custom", path: ["pricePesewas"], message: "Set a price before approving it for publication" });
  });

export const placementUpdateSchema = z
  .strictObject({
    expectedVersion: version,
    publicSlug: slug.optional(),
    publicTitle: placementFields.publicTitle.optional(),
    publicSummary: placementFields.publicSummary,
    photoAssetRef: placementFields.photoAssetRef.optional(),
    widthMm: placementFields.widthMm.optional(),
    heightMm: placementFields.heightMm.optional(),
    resolutionWidthPx: placementFields.resolutionWidthPx.optional(),
    resolutionHeightPx: placementFields.resolutionHeightPx.optional(),
    orientation: placementFields.orientation.optional(),
    operatingHoursSpec: placementFields.operatingHoursSpec.optional(),
    capacity: placementFields.capacity.optional(),
    creativeSpecPublic: placementFields.creativeSpecPublic,
    pricePesewas: placementFields.pricePesewas.optional(),
    pricePublishApproved: placementFields.pricePublishApproved.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), { message: "Provide at least one change", path: ["publicTitle"] });

export { formatIssues };

export const readinessUpsertSchema = z
  .strictObject({
    placementId: z.uuid().nullable().optional(),
    requirementType: z.enum(READINESS_REQUIREMENTS),
    status: z.enum(["PENDING", "VERIFIED", "NOT_REQUIRED", "REVOKED"]),
    /** Calendar date in Africa/Accra. Valid through the end of that day. */
    validUntil: z.string().refine((v) => parseAccraDate(v) !== null, "Use a real date as YYYY-MM-DD").optional(),
    noExpiry: z.boolean().optional(),
    notRequiredReason: z.string().trim().max(MAX_REASON_LENGTH).optional(),
    privateReference: optionalText(200),
    privateNotes: optionalText(2000),
    expectedVersion: version.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.status === "VERIFIED") {
      if ((v.validUntil === undefined) === (v.noExpiry !== true)) ctx.addIssue({ code: "custom", path: ["validUntil"], message: "Give an expiry date, or explicitly mark no expiry" });
    } else if (v.validUntil !== undefined || v.noExpiry) {
      ctx.addIssue({ code: "custom", path: ["validUntil"], message: "Expiry applies to verified records only" });
    }
    if (v.status === "NOT_REQUIRED" && !v.notRequiredReason) ctx.addIssue({ code: "custom", path: ["notRequiredReason"], message: "Give the reason this is not required" });
  });

export const lifecycleSchema = z.strictObject({
  expectedVersion: version,
  reason: z.string().trim().min(1, "A reason is required").max(MAX_REASON_LENGTH),
});

export const unpublishSchema = z.strictObject({
  expectedVersion: version,
  action: z.enum(["unpublish", "pause", "archive"]).default("unpublish"),
  reason: z.string().trim().min(1, "A reason is required").max(MAX_REASON_LENGTH),
});

export const settingsUpdateSchema = z
  .strictObject({
    expectedVersion: version,
    allowPriceDisplay: z.boolean().optional(),
    contactEmail: z.email().max(200).nullable().optional(),
    contactWhatsapp: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, "Use international format, for example +233...").nullable().optional(),
    termsVersion: optionalText(60),
    founderContent: optionalText(4000),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), { message: "Provide at least one change", path: ["allowPriceDisplay"] });

export const lifecycleStates = LIFECYCLES;
