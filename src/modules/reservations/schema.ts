import { z } from "zod";

const version = z.number().int().min(1).max(2_000_000_000);
const instant = z.iso.datetime({ offset: true, message: "Use an ISO date and time with a time zone" });

export const holdQuoteSchema = z.strictObject({ expectedVersion: version });
export const releaseQuoteSchema = z.strictObject({ expectedVersion: version });

/**
 * Documented written acceptance, entered by the admin. `contractRef` is the reference of the signed quote, contract or
 * evidence (an identifier, not the document). `note` must stay free of personal data: it is stored but never audited.
 */
export const confirmQuoteSchema = z.strictObject({
  expectedVersion: version,
  termsVersion: z.string().trim().min(1, "Enter the terms version the client accepted").max(80),
  contractRef: z.string().trim().min(1, "Enter the reference of the written acceptance").max(160),
  acceptanceReceivedAt: instant,
  note: z.string().trim().max(500).nullable().optional(),
});

export const expireDueSchema = z.strictObject({ limit: z.number().int().min(1).max(500).optional() });
