import { parseLeadPayload } from "@/modules/leads/schema";
import { ACCEPTED_PRIVACY_VERSIONS, type FieldErrors, type LeadPayload } from "@/modules/leads/types";

/**
 * Renewal request body. Only these fields are accepted (unknown keys are refused). Everything else about the lead (name, organisation, contact,
 * area, location) is taken from the signed-in member and their own booking on the server, never from the request.
 */
const RENEWAL_KEYS = ["brief", "preferredStart", "preferredEndExclusive", "privacyAcknowledged", "privacyVersion"] as const;

export type RenewalServerFacts = { name: string; organization: string; email: string; area: string | null; placementId: string | null };

/**
 * Builds the lead payload through the SAME schema as the public form, so trimming, NFC normalisation, control character, date and length rules are
 * identical. Turnstile does not apply to an authenticated member, so the schema's captcha field gets a fixed placeholder that is never verified or stored.
 */
export function parseRenewalPayload(input: unknown, facts: RenewalServerFacts): { ok: true; data: LeadPayload } | { ok: false; fields: FieldErrors } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, fields: { body: "Send a JSON object." } };
  const body = input as Record<string, unknown>;
  const unknown = Object.keys(body).filter((k) => !(RENEWAL_KEYS as readonly string[]).includes(k));
  if (unknown.length > 0) return { ok: false, fields: Object.fromEntries(unknown.map((k) => [k, "This field is not accepted."])) };
  const parsed = parseLeadPayload({
    type: "ADVERTISER",
    name: facts.name,
    organization: facts.organization,
    email: facts.email,
    interest: "UNSURE",
    area: facts.area ?? undefined,
    placementId: facts.placementId ?? undefined,
    brief: body.brief,
    preferredStart: body.preferredStart,
    preferredEndExclusive: body.preferredEndExclusive,
    privacyAcknowledged: body.privacyAcknowledged,
    privacyVersion: body.privacyVersion ?? ACCEPTED_PRIVACY_VERSIONS[0],
    marketingOptIn: false,
    captchaToken: "portal-session",
  });
  // Server-derived fields must never produce a field error the member cannot fix: report them under one key.
  if (!parsed.ok) {
    const own = Object.fromEntries(Object.entries(parsed.fields).filter(([k]) => (RENEWAL_KEYS as readonly string[]).includes(k)));
    return { ok: false, fields: Object.keys(own).length ? own : { body: "Your account details could not be used for this request. Contact Keryx." } };
  }
  return parsed;
}
