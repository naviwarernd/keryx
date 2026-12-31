import { z } from "zod";
import { BOOKING_STATUSES } from "@/db/schema/commercial";

const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Use a valid id");

export const listBookingsSchema = z.strictObject({
  status: z.enum(BOOKING_STATUSES).optional(),
  organizationId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
