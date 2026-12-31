import { z } from "zod";
import { ADJUSTMENT_KINDS, PAYMENT_METHODS } from "@/db/schema/commercial";
import { parsePesewas } from "@/modules/quotes/pricing";

const version = z.number().int().min(1).max(2_000_000_000);
const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Use a valid id");
const instant = z.iso.datetime({ offset: true, message: "Use an ISO date and time with a time zone" });
const reason = z.string().trim().min(3, "Enter a reason of at least 3 characters").max(500);

/** Whole pesewas, strictly positive, as a safe integer or a decimal string. */
const positiveMoney = z
  .union([z.number(), z.string()], { error: "Enter an amount in whole pesewas" })
  .refine((v) => {
    const n = parsePesewas(v);
    return n !== null && n > 0n;
  }, "Enter a whole number of pesewas greater than 0")
  .transform((v) => parsePesewas(v) as bigint);

/** A payment report. `provider` is the bank or mobile money network; there is no card data and no receipt upload. */
export const recordPaymentSchema = z.strictObject({
  method: z.enum(PAYMENT_METHODS),
  provider: z.string().trim().min(1, "Enter the bank or mobile money network").max(80),
  reference: z.string().trim().min(1, "Enter the payment reference").max(120),
  amountPesewas: positiveMoney,
  currency: z.string().trim().min(1, "Enter the currency").max(8),
  reportedAt: instant,
});

/**
 * Verification is deliberately a separate command from recording. `confirmClearedFunds` must be the literal `true`:
 * the admin states that the funds were seen as cleared (bank statement or mobile money record). A screenshot never verifies.
 */
export const verifyPaymentSchema = z.strictObject({
  expectedVersion: version,
  confirmClearedFunds: z.literal(true, { error: "Confirm that the funds were seen as cleared" }),
  clearanceRef: z.string().trim().min(3, "Enter the cleared-funds evidence reference").max(200),
});

export const rejectPaymentSchema = z.strictObject({ expectedVersion: version, reason });
export const reversePaymentSchema = z.strictObject({ expectedVersion: version, reason });

export const recordAdjustmentSchema = z.strictObject({
  paymentId: uuid,
  expectedPaymentVersion: version,
  kind: z.enum(ADJUSTMENT_KINDS),
  amountPesewas: positiveMoney,
  reason,
  externalRef: z.string().trim().max(160).nullable().optional(),
});

export const voidInvoiceSchema = z.strictObject({ expectedVersion: version, reason });
export const reissueInvoiceSchema = z.strictObject({ reason });
