import { z } from "zod";
import { LEAD_STATES } from "./constants";
import { MAX_REASON_LENGTH } from "./transitions";

export const MAX_NOTE_LENGTH = 4000;

/**
 * Strict: unknown keys (reference, type, consent, source, name, contact fields) are rejected, so
 * immutable evidence cannot be sent through PATCH. The database triggers enforce the same rule.
 */
export const leadUpdateSchema = z
  .strictObject({
    expectedVersion: z.number().int().min(1).max(2_000_000_000),
    state: z.enum(LEAD_STATES).optional(),
    reason: z.string().trim().min(1).max(MAX_REASON_LENGTH).optional(),
    assignedStaffId: z.string().min(1).max(100).nullable().optional(),
    followUpAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .refine((v) => v.state !== undefined || v.assignedStaffId !== undefined || v.followUpAt !== undefined, {
    message: "Provide a state, assignee or follow-up change",
    path: ["state"],
  })
  .refine((v) => v.reason === undefined || v.state !== undefined, { message: "A reason only applies to a state change", path: ["reason"] });

export type LeadUpdateInput = z.infer<typeof leadUpdateSchema>;

export const leadNoteSchema = z.strictObject({
  body: z.string().trim().min(1).max(MAX_NOTE_LENGTH),
});

export type LeadNoteInput = z.infer<typeof leadNoteSchema>;

export function zodFields(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[String(issue.path[0] ?? "body")] ??= issue.message === "Invalid input" ? "Invalid value" : issue.message;
  return fields;
}
