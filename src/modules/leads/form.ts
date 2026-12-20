// Pure, client-safe helpers for the public enquiry forms. No server-only, drizzle or pg imports:
// this file is bundled into the browser together with the shared Zod schema.
import { PRODUCT_INTERESTS } from "./constants";
import { parseLeadPayload } from "./schema";
import { ACCEPTED_PRIVACY_VERSIONS, type FieldErrors } from "./types";

export type FormKind = "ADVERTISER" | "HOST";
export type FormValues = Record<string, string | boolean>;

export const PRIVACY_VERSION = ACCEPTED_PRIVACY_VERSIONS[ACCEPTED_PRIVACY_VERSIONS.length - 1]!;

/** Token the test adapter accepts. Used only when the Turnstile site key is a Cloudflare dummy key and APP_ENV is not production. */
export const TEST_CAPTCHA_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

const CHECKBOXES = new Set(["privacyAcknowledged", "marketingOptIn"]);

/** Field order is also the order of the error summary. */
export const FIELD_ORDER: Record<FormKind, readonly string[]> = {
  ADVERTISER: [
    "name",
    "organization",
    "email",
    "phone",
    "channel",
    "interest",
    "placementId",
    "area",
    "preferredStart",
    "preferredEndExclusive",
    "budgetRange",
    "brief",
    "privacyAcknowledged",
    "captchaToken",
  ],
  HOST: [
    "name",
    "organization",
    "email",
    "phone",
    "channel",
    "hostType",
    "venueCategory",
    "area",
    "equipmentHoursDescription",
    "authority",
    "privacyAcknowledged",
    "captchaToken",
  ],
};

/** Fields that exist on the form besides FIELD_ORDER (never in the summary). */
const EXTRA_FIELDS = ["marketingOptIn"] as const;

export function emptyValues(kind: FormKind, initial: Partial<Record<string, string>> = {}): FormValues {
  const values: FormValues = {};
  for (const name of [...FIELD_ORDER[kind], ...EXTRA_FIELDS]) {
    if (name === "captchaToken") continue;
    values[name] = CHECKBOXES.has(name) ? false : "";
  }
  for (const [name, value] of Object.entries(initial)) {
    if (value !== undefined && name in values && !CHECKBOXES.has(name)) values[name] = value;
  }
  return values;
}

// ---------------------------------------------------------------- UTM

export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;
const UTM_VALUE = /^[A-Za-z0-9._~+\- ]{1,100}$/;

export type Utm = Partial<Record<"source" | "medium" | "campaign" | "term" | "content", string>>;

type ParamSource = URLSearchParams | Record<string, string | string[] | undefined>;
function readParam(params: ParamSource, key: string): string | undefined {
  const raw = params instanceof URLSearchParams ? params.get(key) : params[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" ? value : undefined;
}

/**
 * Known UTM keys only, each value 1 to 100 characters of letters, digits and . _ ~ + - space.
 * Anything else (including values that look like an email address or URL) is dropped.
 */
export function extractUtm(params: ParamSource): Utm {
  const utm: Utm = {};
  for (const key of UTM_KEYS) {
    const value = readParam(params, key)?.trim();
    if (value && UTM_VALUE.test(value)) utm[key.slice(4) as keyof Utm] = value;
  }
  return utm;
}

/** The API and database persist source, medium and campaign only. Term and content are dropped before sending. */
export function persistedUtm(utm: Utm): { source?: string; medium?: string; campaign?: string } | undefined {
  const out: { source?: string; medium?: string; campaign?: string } = {};
  if (utm.source) out.source = utm.source;
  if (utm.medium) out.medium = utm.medium;
  if (utm.campaign) out.campaign = utm.campaign;
  return Object.keys(out).length > 0 ? out : undefined;
}

// ---------------------------------------------------------------- Preselection

export type EligiblePlacement = { id: string; slug: string; format: "WALL" | "SCREEN" };

/**
 * Query preselection. `placement` is a public slug and counts only when inventory is enabled and the
 * placement is in the eligible list; it also fixes the format. `format` counts only for a known value.
 */
export function resolvePreselection(
  params: ParamSource,
  placements: readonly EligiblePlacement[],
  inventoryEnabled: boolean,
): { placementId?: string; interest?: string } {
  const out: { placementId?: string; interest?: string } = {};
  const format = readParam(params, "format")?.trim().toUpperCase();
  if (format && (PRODUCT_INTERESTS as readonly string[]).includes(format)) out.interest = format;
  const slug = readParam(params, "placement")?.trim();
  if (inventoryEnabled && slug) {
    const found = placements.find((p) => p.slug === slug || p.id === slug.toLowerCase());
    if (found) {
      out.placementId = found.id;
      out.interest = found.format;
    }
  }
  return out;
}

// ---------------------------------------------------------------- Payload and validation

export type PayloadContext = { captchaToken?: string; utm?: Utm };

/** Maps form state to the API body. Blank fields are omitted; the honeypot is included only when filled. */
export function buildPayload(kind: FormKind, values: FormValues, context: PayloadContext = {}): Record<string, unknown> {
  const payload: Record<string, unknown> = { type: kind, privacyVersion: PRIVACY_VERSION };
  for (const name of [...FIELD_ORDER[kind], ...EXTRA_FIELDS]) {
    if (name === "captchaToken") continue;
    const value = values[name];
    if (CHECKBOXES.has(name)) payload[name] = value === true;
    else if (typeof value === "string" && value.trim() !== "") payload[name] = value;
  }
  if (context.captchaToken) payload.captchaToken = context.captchaToken;
  const utm = context.utm ? persistedUtm(context.utm) : undefined;
  if (utm) payload.utm = utm;
  const honeypot = values.honeypot;
  if (typeof honeypot === "string" && honeypot !== "") payload.honeypot = honeypot;
  return payload;
}

/** Client side validation with the same schema the server uses. Empty object when valid. */
export function validatePayload(payload: Record<string, unknown>): FieldErrors {
  const result = parseLeadPayload(payload);
  if (result.ok) return {};
  const fields = { ...result.fields };
  // Zod skips cross-field rules while a field type check fails. Repeat the two "missing" rules (same messages
  // as the schema) so visitors see every problem at once instead of in two rounds.
  const blank = (name: string) => typeof payload[name] !== "string" || (payload[name] as string).trim() === "";
  if (blank("email") && blank("phone")) fields.email ??= "Provide email or phone";
  if (payload.type === "ADVERTISER" && blank("area") && blank("placementId")) fields.area ??= "Enter an area or choose a location";
  return fields;
}

/** Summary entries ordered like the form. Unknown keys come last. */
export function orderErrors(kind: FormKind, fields: FieldErrors): { name: string; message: string }[] {
  const order = FIELD_ORDER[kind];
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index === -1 ? order.length : index;
  };
  return Object.entries(fields)
    .map(([name, message]) => ({ name, message }))
    .sort((a, b) => rank(a.name) - rank(b.name));
}

// ---------------------------------------------------------------- Response mapping

export type SubmitOutcome =
  | { kind: "success"; reference: string }
  | { kind: "invalid"; fields: FieldErrors; message: string }
  | { kind: "rate_limited"; message: string; retryAfterSeconds?: number }
  | { kind: "unavailable"; message: string }
  | { kind: "conflict"; message: string }
  | { kind: "network"; message: string }
  | { kind: "error"; message: string };

const REFERENCE = /^KX-[A-Z0-9]{8}$/;
export const GENERIC_ERROR = "We could not send this form. Check the details and try again.";

export function retryAfterText(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "Please try again later.";
  if (seconds < 60) return "Please try again in less than a minute.";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `Please try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
  const hours = Math.ceil(minutes / 60);
  return `Please try again in about ${hours} ${hours === 1 ? "hour" : "hours"}.`;
}

export function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value || !/^\d{1,7}$/.test(value.trim())) return undefined;
  return Number(value.trim());
}

/** Maps an HTTP response to what the form shows. Success requires a 201 with a well-formed server reference. */
export function mapResponse(status: number, body: unknown, retryAfterHeader?: string | null): SubmitOutcome {
  const record = (body && typeof body === "object" ? body : {}) as { data?: { reference?: unknown }; error?: { fields?: unknown } };
  if (status === 201) {
    const reference = record.data?.reference;
    if (typeof reference === "string" && REFERENCE.test(reference)) return { kind: "success", reference };
    return { kind: "error", message: GENERIC_ERROR };
  }
  if (status === 422) {
    const raw = record.error?.fields;
    const fields: FieldErrors = {};
    if (raw && typeof raw === "object") {
      for (const [name, message] of Object.entries(raw)) if (typeof message === "string") fields[name] = message;
    }
    // Honeypot and Idempotency-Key problems come back without a field the visitor can fix.
    delete fields.idempotencyKey;
    return { kind: "invalid", fields, message: Object.keys(fields).length > 0 ? "Review the highlighted fields." : GENERIC_ERROR };
  }
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfter(retryAfterHeader);
    return {
      kind: "rate_limited",
      retryAfterSeconds,
      message: `Too many requests from this connection. ${retryAfterText(retryAfterSeconds)}`,
    };
  }
  if (status === 503) {
    return { kind: "unavailable", message: "The form is temporarily unavailable. Please try again in a little while." };
  }
  if (status === 409) {
    return { kind: "conflict", message: "This form was already sent with different details. Review it and send it again." };
  }
  return { kind: "error", message: GENERIC_ERROR };
}

export const NETWORK_OUTCOME: SubmitOutcome = {
  kind: "network",
  message: "We could not reach the server. Check your connection and try again. Your details are still in the form.",
};

/** Turnstile tokens are single use: any outcome except success needs a fresh token. */
export const needsFreshCaptcha = (outcome: SubmitOutcome): boolean => outcome.kind !== "success";
/** Only success and a 409 conflict retire the Idempotency-Key. Every other failure keeps it for the retry. */
export const retiresKey = (outcome: SubmitOutcome): boolean => outcome.kind === "success" || outcome.kind === "conflict";

// ---------------------------------------------------------------- Idempotency key persistence

export type KeyStorage = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };

const storageName = (kind: FormKind) => `keryx.idempotency.${kind}`;

/** FNV-1a over the payload without the volatile captcha token and honeypot. Not security relevant: it only detects edits. */
export function payloadFingerprint(payload: Record<string, unknown>): string {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { captchaToken, honeypot, ...stable } = payload;
  const canonical = JSON.stringify(Object.entries(stable).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}:${canonical.length}`;
}

/**
 * Returns the stored key when the payload is unchanged since the last attempt, otherwise creates and stores a new one.
 * Storage errors (private mode, quota) fall back to a fresh key without persistence.
 */
export function resolveIdempotencyKey(
  storage: KeyStorage | null,
  kind: FormKind,
  fingerprint: string,
  createKey: () => string = () => crypto.randomUUID(),
): string {
  try {
    const raw = storage?.getItem(storageName(kind));
    if (raw) {
      const stored = JSON.parse(raw) as { key?: unknown; fingerprint?: unknown };
      if (typeof stored.key === "string" && stored.fingerprint === fingerprint) return stored.key;
    }
  } catch {
    // Corrupt or unavailable storage: fall through to a new key.
  }
  const key = createKey();
  try {
    storage?.setItem(storageName(kind), JSON.stringify({ key, fingerprint }));
  } catch {
    // Not persisted. The caller still uses the key for this attempt.
  }
  return key;
}

export function clearIdempotencyKey(storage: KeyStorage | null, kind: FormKind): void {
  try {
    storage?.removeItem(storageName(kind));
  } catch {
    // Nothing to clear.
  }
}
