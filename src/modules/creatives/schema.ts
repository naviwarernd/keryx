import { z } from "zod";
import { MAX_CREATIVE_IMAGE_BYTES } from "./types";

/** Request shapes for the creative API (routes arrive in a later B6 feature). Filenames are never accepted. */
export const uploadTokenRequestSchema = z.strictObject({
  bookingLineId: z.uuid().optional(),
  mime: z.string().min(1).max(100),
  sizeBytes: z.number().int().positive().max(MAX_CREATIVE_IMAGE_BYTES),
  rightsAcknowledged: z.literal(true),
});

export const completeUploadRequestSchema = z.strictObject({
  assetId: z.uuid(),
});

export type UploadTokenRequest = z.infer<typeof uploadTokenRequestSchema>;
