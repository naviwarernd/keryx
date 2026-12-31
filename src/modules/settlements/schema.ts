import { z } from "zod";
import { PAYOUT_METHODS } from "@/db/schema/delivery";

const version = z.number().int().min(1).max(2_000_000_000);
const text = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date as YYYY-MM-DD").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), "Use a real calendar date");
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a calendar month as YYYY-MM");

/**
 * The host share is entered by the founder from the signed agreement. There is deliberately no default and no suggested value.
 * `signedConfirmed` is a plain checkbox state: false records an unsigned agreement, which blocks approval.
 */
export const createAgreementSchema = z
  .strictObject({
    shareBps: z.number({ error: "Enter the host share in basis points (2000 is 20%)" }).int("Use whole basis points").min(0).max(10_000, "The share cannot exceed 10000 basis points"),
    effectiveFrom: dateOnly,
    effectiveTo: dateOnly.nullable().optional(),
    agreementReference: text(200, "Enter the agreement reference"),
    signedOn: text(80, "Enter when the agreement was signed"),
    signedConfirmed: z.boolean({ error: "Confirm whether the agreement is signed" }),
    allocationMethod: text(500, "Enter the allocation method"),
  })
  .refine((v) => v.effectiveTo == null || v.effectiveTo > v.effectiveFrom, { path: ["effectiveTo"], message: "The end date must be after the start date (end is exclusive)" });

export const createSettlementSchema = z.strictObject({ siteId: z.uuid(), period: monthSchema });
export const recomputeSettlementSchema = z.strictObject({ expectedVersion: version });
export const approveSettlementSchema = z.strictObject({ expectedVersion: version, expectedInputHash: z.string().regex(/^[0-9a-f]{64}$/, "Recompute before approving"), acknowledgeReportedPayments: z.boolean().optional() });
export const newRevisionSchema = z.strictObject({ reason: text(500, "Enter why a correction is needed") });

export const recordPayoutSchema = z
  .strictObject({
    expectedVersion: version,
    method: z.enum(PAYOUT_METHODS),
    externalReference: text(200, "Enter the bank or mobile money reference"),
    paidOn: dateOnly,
    amountPesewas: z.union([z.number(), z.string()]).transform((v, ctx) => {
      if (typeof v === "number" ? !Number.isSafeInteger(v) : !/^\d{1,18}$/.test(v)) {
        ctx.addIssue({ code: "custom", message: "Enter whole pesewas" });
        return z.NEVER;
      }
      const n = BigInt(v);
      if (n <= 0n) {
        ctx.addIssue({ code: "custom", message: "The amount must be above 0" });
        return z.NEVER;
      }
      return n;
    }),
    partialReason: z.string().trim().max(500).nullable().optional(),
  });

import { SETTLEMENT_STATUSES } from "@/db/schema/delivery";

export const listSettlementsSchema = z.strictObject({
  siteId: z.uuid().optional(),
  period: monthSchema.optional(),
  status: z.enum(SETTLEMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const previewSettlementSchema = z.strictObject({ siteId: z.uuid(), period: monthSchema });
export const downloadFormatSchema = z.enum(["html", "csv"]);
