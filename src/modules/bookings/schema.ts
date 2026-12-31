import { z } from "zod";
import { BOOKING_STATUSES } from "@/db/schema/commercial";

const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Use a valid id");

export const listBookingsSchema = z.strictObject({
  status: z.enum(BOOKING_STATUSES).optional(),
  organizationId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

// ---------------------------------------------------------------- B5 booking operations

const version = z.number().int().min(1).max(2_000_000_000);
const instant = z.iso.datetime({ offset: true, message: "Use an ISO date and time with a time zone" });
const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const reason = text(500, "Give a reason");

export const recordScheduleSchema = z.strictObject({
  expectedVersion: version,
  operatingWindow: text(300, "Describe the agreed operating window"),
  loopDescription: z.string().trim().max(500).nullable().optional(),
  deviceReference: text(300, "Enter the device or playlist reference"),
});

/** Manual stand-ins for the creative approval (B6) and the report or evidence approval (B9). The reason is mandatory. */
export const gateRecordSchema = z.strictObject({ expectedVersion: version, reason });

export const FINANCIAL_CHOICES = ["NO_REFUND_DUE", "REFUND_REQUIRED", "CREDIT"] as const;
const amount = z.union([z.number(), z.string()]).refine((v) => /^[0-9]{1,15}$/.test(String(v)) && BigInt(String(v)) > 0n, "Enter a whole number of pesewas above 0");

export const transitionSchema = z.discriminatedUnion("target", [
  z.strictObject({ target: z.literal("SCHEDULED"), expectedVersion: version }),
  z.strictObject({ target: z.literal("LIVE"), expectedVersion: version, activatedAt: instant, evidenceNote: text(1000, "Record the activation evidence note") }),
  z.strictObject({ target: z.literal("COMPLETED"), expectedVersion: version }),
  z.strictObject({
    target: z.literal("CANCELLED"),
    expectedVersion: version,
    reason,
    financialHandling: z.enum(FINANCIAL_CHOICES),
    amountPesewas: amount.nullable().optional(),
    retainFundsAcknowledged: z.boolean().optional(),
  }),
]);
export type TransitionInput = z.infer<typeof transitionSchema>;

export const cancelSchema = z.strictObject({ expectedVersion: version, reason, financialHandling: z.enum(FINANCIAL_CHOICES), amountPesewas: amount.nullable().optional(), retainFundsAcknowledged: z.boolean().optional() });

export const openIncidentSchema = z
  .strictObject({
    cause: text(1000, "Describe the cause"),
    affectedFrom: instant.nullable().optional(),
    affectedTo: instant.nullable().optional(),
    response: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((v) => !v.affectedFrom || !v.affectedTo || new Date(v.affectedTo) > new Date(v.affectedFrom), { message: "The end must be after the start", path: ["affectedTo"] });

export const resolveIncidentSchema = z.strictObject({
  expectedVersion: version,
  response: text(1000, "Describe the response"),
  makegoodDecision: z.enum(["NONE", "MAKEGOOD", "CREDIT"]).nullable().optional(),
});

export const listIncidentsSchema = z.strictObject({ state: z.enum(["OPEN", "RESOLVED"]).optional() });
