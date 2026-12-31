import { z } from "zod";
import { QUOTE_LINE_FORMATS } from "@/db/schema/commercial";
import { isValidDateString } from "./dates";
import { parsePesewas } from "./pricing";
import { MAX_HOLD_HOURS, MAX_LINE_QUANTITY, MAX_LINES_PER_QUOTE, MAX_PAGE } from "./types";

/** Field errors keyed by the full path (for example `lines.0.mediaPesewas`), first message per field. */
export function quoteZodFields(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.map(String).join(".") : "body";
    fields[key] ??= issue.message === "Invalid input" ? "Invalid value" : issue.message;
  }
  return fields;
}

const version = z.number().int().min(1).max(2_000_000_000);
const uuid = z.string().regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "Use a valid id");
const day = z.string().refine(isValidDateString, "Use a real date as YYYY-MM-DD");
const note = (max: number) => z.string().trim().max(max);
const instant = z.iso.datetime({ offset: true, message: "Use an ISO date and time with a time zone" });

/** Whole pesewas as a safe integer or a decimal string. The founder types every amount; there is no default. */
const money = z
  .union([z.number(), z.string()], { error: "Enter an amount in whole pesewas" })
  .refine((v) => parsePesewas(v) !== null, "Enter a whole number of pesewas (0 or more)")
  .transform((v) => parsePesewas(v) as bigint);

export const lineInputSchema = z
  .strictObject({
    /** Null or omitted only for a conditional prospect line; then `scopeNote` says what is wanted. */
    placementId: uuid.nullable().optional(),
    format: z.enum(QUOTE_LINE_FORMATS),
    startDate: day,
    /** Exclusive end date. */
    endDate: day,
    quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY),
    unitRatePesewas: money,
    mediaPesewas: money,
    productionPesewas: money,
    discountPesewas: money,
    taxPesewas: money,
    /** Optional. When given it must equal media + production - discount + tax. */
    amountPesewas: money.optional(),
    /** The founder's tax label for this line (for example the levy name). Never calculated. */
    taxLabel: note(80).nullable().optional(),
    scopeNote: note(500).nullable().optional(),
    allocationRationale: note(500).nullable().optional(),
  })
  .refine((l) => l.placementId || (l.scopeNote && l.scopeNote.length > 0), { message: "Describe the prospect placement in the scope note", path: ["scopeNote"] });

export type LineInput = z.infer<typeof lineInputSchema>;

const lines = z.array(lineInputSchema).max(MAX_LINES_PER_QUOTE);
const holdHours = z.number().int().min(1).max(MAX_HOLD_HOURS);

export const createQuoteSchema = z.strictObject({
  organizationId: uuid,
  leadId: uuid.nullable().optional(),
  validUntil: instant.nullable().optional(),
  holdDurationHours: holdHours.optional(),
  lines: lines.optional(),
});

export const updateQuoteSchema = z
  .strictObject({
    expectedVersion: version,
    validUntil: instant.nullable().optional(),
    holdDurationHours: holdHours.optional(),
    lines: lines.optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), { message: "Nothing to change" });

export const closeQuoteSchema = z.strictObject({
  expectedVersion: version,
  status: z.enum(["DECLINED", "WITHDRAWN"]),
  reason: z.string().trim().min(1, "Enter a reason").max(500),
});

export const sendQuoteSchema = z.strictObject({ expectedVersion: version });
export const amendQuoteSchema = z.strictObject({ expectedVersion: version });

/** Explicit, audited link actions. `leadId: null` unlinks the lead. The organization can only be re-pointed on a draft. */
export const linkQuoteSchema = z
  .strictObject({ expectedVersion: version, leadId: uuid.nullable().optional(), organizationId: uuid.optional() })
  .refine((v) => v.leadId !== undefined || v.organizationId !== undefined, { message: "Nothing to link" });

export const listQuotesSchema = z.strictObject({
  status: z.enum(["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN"]).optional(),
  organizationId: uuid.optional(),
  q: z.string().trim().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const availabilityQuerySchema = z
  .strictObject({ placementId: uuid, startDate: day, endDate: day })
  .refine((v) => v.endDate > v.startDate, { message: "The end date must be after the start date (exclusive)", path: ["endDate"] });
