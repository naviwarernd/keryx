import { z } from "zod";
import { BUDGET_RANGES, CHANNELS, AUTHORITY_CLAIMS, HOST_TYPES, PRODUCT_INTERESTS } from "@/db/schema/leads";
import { ACCEPTED_PRIVACY_VERSIONS, type FieldErrors } from "./types";

// C0 and C1 control characters, including NUL, newline and tab.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
// Multi-line free text may keep line breaks and tabs, but nothing else.
const CONTROL_EXCEPT_NEWLINE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

/** Trims, NFC-normalizes and maps blank to undefined. Non-strings pass through for zod to reject. */
const clean = (value: unknown): unknown => {
  if (typeof value !== "string") return value;
  const text = value.normalize("NFC").trim();
  return text === "" ? undefined : text;
};
const cleanMultiline = (value: unknown): unknown => {
  const text = clean(value);
  return typeof text === "string" ? text.replace(/\r\n?/g, "\n") : text;
};

const text = (min: number, max: number, label: string) =>
  z.preprocess(
    clean,
    z
      .string({ error: `${label} is required` })
      .min(min, `${label} must be at least ${min} characters`)
      .max(max, `${label} must be at most ${max} characters`)
      .refine((v) => !CONTROL.test(v), `${label} contains invalid characters`),
  );

const optionalText = (max: number, label: string, multiline = false) =>
  z.preprocess(
    multiline ? cleanMultiline : clean,
    z
      .string()
      .max(max, `${label} must be at most ${max} characters`)
      .refine((v) => !(multiline ? CONTROL_EXCEPT_NEWLINE : CONTROL).test(v), `${label} contains invalid characters`)
      .optional(),
  );

const optionalEnum = <T extends readonly [string, ...string[]]>(values: T, label: string) =>
  z.preprocess(clean, z.enum(values, { error: `Choose a valid ${label}` }).optional());

const requiredEnum = <T extends readonly [string, ...string[]]>(values: T, label: string) =>
  z.preprocess(clean, z.enum(values, { error: `Choose a ${label}` }));

/** Lowercased, trimmed email. */
export function normalizeEmail(value: string): string {
  return value.normalize("NFC").trim().toLowerCase();
}

/**
 * Normalizes a phone number to E.164. Accepts spaces, dashes, dots and parentheses, a leading 00 for +,
 * and a Ghana national number (0 followed by 9 digits) which becomes +233. Returns undefined when invalid.
 */
export function normalizePhone(value: string): string | undefined {
  const compact = value.normalize("NFC").trim().replace(/[\s().-]/g, "");
  let candidate = compact;
  if (candidate.startsWith("00")) candidate = `+${candidate.slice(2)}`;
  else if (/^0\d{9}$/.test(candidate)) candidate = `+233${candidate.slice(1)}`;
  return /^\+[1-9]\d{7,14}$/.test(candidate) ? candidate : undefined;
}

const email = z.preprocess(
  (v) => {
    const c = clean(v);
    return typeof c === "string" ? normalizeEmail(c) : c;
  },
  z
    .string()
    .max(254, "Email must be at most 254 characters")
    .refine((v) => !CONTROL.test(v), "Email contains invalid characters")
    .pipe(z.email("Enter a valid email address"))
    .optional(),
);

const phone = z.preprocess(
  clean,
  z
    .string()
    .max(40, "Phone must be at most 40 characters")
    .refine((v) => !CONTROL.test(v), "Phone contains invalid characters")
    .transform((v, ctx) => {
      const normalized = normalizePhone(v);
      if (!normalized) {
        ctx.addIssue({ code: "custom", message: "Enter a valid phone number with country code, for example +233..." });
        return z.NEVER;
      }
      return normalized;
    })
    .optional(),
);

const isoDate = z.preprocess(
  clean,
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD")
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    }, "Enter a real calendar date")
    .optional(),
);

const utmValue = z.preprocess(
  clean,
  z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9._~+\- ]+$/)
    .optional()
    // Invalid attribution is dropped, never a reason to reject the enquiry.
    .catch(undefined),
);
const utm = z
  .object({ source: utmValue, medium: utmValue, campaign: utmValue })
  .optional()
  .catch(undefined);

const marketingFlag = z.preprocess((v) => (v === undefined || v === null ? false : v), z.boolean({ error: "Must be true or false" }));

const common = {
  name: text(2, 100, "Name"),
  organization: text(2, 120, "Organisation"),
  email,
  phone,
  channel: optionalEnum(CHANNELS, "contact channel"),
  brief: optionalText(1500, "Message", true),
  privacyAcknowledged: z.literal(true, { error: "Acknowledge the privacy notice to continue" }),
  privacyVersion: z.enum(ACCEPTED_PRIVACY_VERSIONS, { error: "The privacy notice has changed. Reload the page and try again" }),
  marketingOptIn: marketingFlag,
  utm,
  captchaToken: z.string({ error: "Complete the spam check" }).min(1, "Complete the spam check").max(2048, "Spam check token is invalid"),
  // Bots fill hidden fields. Real users never see it. Accept any shape so a malformed value is
  // still seen by the service and treated as a hit (never coerced away).
  honeypot: z.unknown().optional(),
};

const advertiser = z.object({
  type: z.literal("ADVERTISER"),
  ...common,
  interest: requiredEnum(PRODUCT_INTERESTS, "media interest"),
  area: optionalText(100, "Area"),
  placementId: z.preprocess(clean, z.uuid({ error: "Location reference is invalid" }).optional()),
  preferredStart: isoDate,
  preferredEndExclusive: isoDate,
  budgetRange: optionalEnum(BUDGET_RANGES, "budget range"),
});

const host = z.object({
  type: z.literal("HOST"),
  ...common,
  hostType: requiredEnum(HOST_TYPES, "host type"),
  venueCategory: text(2, 80, "Venue category"),
  area: text(2, 100, "Area"),
  equipmentHoursDescription: optionalText(500, "Description", true),
  authority: optionalEnum(AUTHORITY_CLAIMS, "answer"),
});

export const leadPayloadSchema = z
  .discriminatedUnion("type", [advertiser, host], { error: "Choose advertiser or host" })
  .superRefine((p, ctx) => {
    const add = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (!p.email && !p.phone) {
      add("email", "Provide email or phone");
    }
    if (p.channel === "EMAIL" && !p.email) add("channel", "Add an email address to be contacted by email");
    if ((p.channel === "PHONE" || p.channel === "WHATSAPP") && !p.phone) add("channel", "Add a phone number to be contacted by phone or WhatsApp");
    if (p.type === "ADVERTISER") {
      if (!p.area && !p.placementId) add("area", "Enter an area or choose a location");
      if (!!p.preferredStart !== !!p.preferredEndExclusive) {
        add(p.preferredStart ? "preferredEndExclusive" : "preferredStart", "Provide both dates or neither");
      } else if (p.preferredStart && p.preferredEndExclusive && p.preferredEndExclusive <= p.preferredStart) {
        add("preferredEndExclusive", "The end date must be after the start date");
      }
    }
  });

/** First message per field path. Unknown paths collapse to "body". */
export function toFieldErrors(error: z.ZodError): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join(".") : "body";
    fields[key] ??= issue.message;
  }
  return fields;
}

export function parseLeadPayload(input: unknown): { ok: true; data: z.infer<typeof leadPayloadSchema> } | { ok: false; fields: FieldErrors } {
  const result = leadPayloadSchema.safeParse(input);
  return result.success ? { ok: true, data: result.data } : { ok: false, fields: toFieldErrors(result.error) };
}
