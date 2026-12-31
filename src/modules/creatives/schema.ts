import { z } from "zod";
import { MAX_CREATIVE_IMAGE_BYTES } from "./types";

/** Request shapes for the creative API. Filenames and client-supplied storage keys are never accepted. */
const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Use a valid id");
const version = z.number().int().min(1).max(2_000_000_000);
const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);

export const uploadTokenRequestSchema = z.strictObject({
  bookingLineId: uuid.optional(),
  mime: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive().max(MAX_CREATIVE_IMAGE_BYTES),
  rightsAcknowledged: z.literal(true, { error: "Confirm you hold the rights to this creative" }),
});

export const completeUploadRequestSchema = z.strictObject({
  assetId: uuid,
  bookingLineId: uuid.optional(),
  rightsAcknowledged: z.literal(true, { error: "Confirm you hold the rights to this creative" }),
});

/** Approve needs the regulated-sector clearance reference (enter NOT_APPLICABLE when none applies). Reject needs a reason. */
export const reviewRequestSchema = z.discriminatedUnion("decision", [
  z.strictObject({ decision: z.literal("APPROVE"), expectedVersion: version, regulatoryClearanceRef: text(200, "Enter the clearance reference or NOT_APPLICABLE") }),
  z.strictObject({ decision: z.literal("REJECT"), expectedVersion: version, reason: text(500, "Give a reason") }),
]);

export const scanOverrideRequestSchema = z.strictObject({ expectedVersion: version, reason: text(500, "Give a reason for releasing this file without a clean scan") });

export const listCreativesSchema = z.strictObject({
  status: z.enum(["UPLOADED", "QUARANTINED", "IN_REVIEW", "APPROVED", "REJECTED", "SUPERSEDED"]).optional(),
  bookingId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const purgeRequestSchema = z.strictObject({ limit: z.number().int().min(1).max(100).default(50) });

export type UploadTokenRequest = z.infer<typeof uploadTokenRequestSchema>;
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;
