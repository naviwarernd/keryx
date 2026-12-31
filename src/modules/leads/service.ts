import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { getDb, type Database } from "@/db/client";
import { findPublicPlacementById } from "@/lib/catalog";
import { hmacHex, trustedSource } from "@/lib/client-source";
import { getEnv, type Env } from "@/lib/env";
import { logEvent, type LogSink } from "@/lib/logger";
import { TurnstileUnavailableError, verifyTurnstile } from "@/lib/turnstile";
import { recordAuditEvent } from "@/modules/audit/repo";
import { enqueueOutbox } from "@/modules/notifications/repo";
import { parseLeadPayload } from "./schema";
import {
  claimIdempotency,
  completeIdempotency,
  findIdempotency,
  incrementRateWindow,
  insertLead,
  type NewLead,
  type StoredIdempotency,
} from "./repo";
import {
  IDEMPOTENCY_SCOPE,
  IDEMPOTENCY_TTL_MS,
  MAX_BODY_BYTES,
  RATE_LIMITS,
  type ErrorCode,
  type FieldErrors,
  type LeadPayload,
  type RateLimitRule,
  type ServiceResult,
} from "./types";

export type LeadDeps = {
  env?: () => Env;
  db?: () => Database;
  now?: () => Date;
  requestId?: () => string;
  verifyTurnstile?: (token: string, env: Env) => Promise<boolean>;
  generateReference?: () => string;
  limits?: readonly RateLimitRule[];
  logSink?: LogSink;
};

const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** KX- plus 8 random characters (no look-alike glyphs), matching the lead_reference_format_check. */
export function generateReference(): string {
  let id = "";
  for (let i = 0; i < 8; i++) id += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return `KX-${id}`;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_\-:.]{8,128}$/;

/** Stable JSON: keys sorted, undefined dropped. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Any present value other than an empty string is spam: non-strings and overlong strings count. */
export function isHoneypotHit(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  return true;
}

/** Keyed digest of the normalized payload. Captcha token and honeypot are excluded (volatile). */
export function payloadDigest(payload: LeadPayload, secret: string): string {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { captchaToken, honeypot, ...stable } = payload;
  return hmacHex(secret, "lead-payload", canonicalJson(stable));
}

export function trustedOrigins(env: Pick<Env, "APP_URL" | "NEXT_PUBLIC_SITE_URL">): Set<string> {
  return new Set([new URL(env.APP_URL).origin, new URL(env.NEXT_PUBLIC_SITE_URL).origin]);
}

export function isTrustedOrigin(origin: string | null, env: Pick<Env, "APP_URL" | "NEXT_PUBLIC_SITE_URL">): boolean {
  if (!origin) return false;
  try {
    return trustedOrigins(env).has(new URL(origin).origin);
  } catch {
    return false;
  }
}

export class BodyTooLargeError extends Error {}

/** Reads at most `max` bytes. Rejects early on Content-Length and again while streaming. */
export async function readBodyLimited(request: Request, max: number): Promise<string> {
  const declared = request.headers.get("content-length");
  if (declared !== null && Number(declared) > max) throw new BodyTooLargeError();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

class IdempotencyLostError extends Error {}

export async function createLead(request: Request, deps: LeadDeps = {}): Promise<ServiceResult> {
  const now = deps.now ?? (() => new Date());
  const requestId = (deps.requestId ?? (() => `req_${randomBytes(12).toString("hex")}`))();
  const log = (level: "info" | "warn" | "error", event: string, fields: Record<string, string | number> = {}) =>
    logEvent(level, event, { requestId, event, ...fields }, deps.logSink);

  const respond = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): ServiceResult => ({
    status,
    body: { ...body, requestId },
    headers: { "cache-control": "no-store", "x-request-id": requestId, ...headers },
  });
  const fail = (status: number, code: ErrorCode, message: string, fields?: FieldErrors, headers?: Record<string, string>) =>
    respond(status, { error: { code, message, ...(fields ? { fields } : {}) } }, headers);
  const unavailable = () => fail(503, "SERVICE_UNAVAILABLE", "This service is temporarily unavailable. Please try again later.", undefined, { "retry-after": "60" });
  const replay = (stored: StoredIdempotency, digest: string): ServiceResult => {
    if (stored.payloadHash !== digest) {
      return fail(409, "IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used with a different request.");
    }
    if (stored.responseCode === null) return unavailable();
    return {
      status: stored.responseCode,
      body: stored.responseJson,
      headers: { "cache-control": "no-store", "x-request-id": requestId, "idempotent-replay": "true" },
    };
  };

  // 1. Flag and dependencies. Fails closed: anything other than the literal "true" is off.
  let env: Env;
  let db: Database;
  try {
    env = (deps.env ?? getEnv)();
    if (!env.ENABLE_PUBLIC_LEADS || !env.RATE_LIMIT_HMAC_SECRET || !env.TURNSTILE_SECRET_KEY) {
      log("info", "leads.disabled");
      return unavailable();
    }
    db = (deps.db ?? getDb)();
  } catch (error) {
    log("error", "leads.dependencies_unavailable", { errorName: error instanceof Error ? error.name : "unknown" });
    return unavailable();
  }
  const secret = env.RATE_LIMIT_HMAC_SECRET;

  // 2. Origin. Compared with configured origins, never with the client supplied Host.
  if (!isTrustedOrigin(request.headers.get("origin"), env)) {
    log("warn", "leads.origin_rejected");
    return fail(403, "ORIGIN_NOT_ALLOWED", "This request origin is not allowed.");
  }

  // 3. Size, then JSON.
  let raw: string;
  try {
    raw = await readBodyLimited(request, MAX_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return fail(413, "PAYLOAD_TOO_LARGE", `The request body must be at most ${MAX_BODY_BYTES} bytes.`);
    }
    return fail(400, "MALFORMED_JSON", "The request body could not be read.");
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail(400, "MALFORMED_JSON", "The request body is not valid JSON.");
  }

  // 4. Rate limit on an HMAC of the trusted source, before any expensive work.
  try {
    const keyHmac = hmacHex(secret, "lead-rate", trustedSource(request.headers));
    const at = now();
    for (const rule of deps.limits ?? RATE_LIMITS) {
      const windowStart = new Date(Math.floor(at.getTime() / rule.windowMs) * rule.windowMs);
      const windowEnd = new Date(windowStart.getTime() + rule.windowMs);
      const count = await incrementRateWindow(db, {
        keyHmac,
        purpose: rule.purpose,
        windowStart,
        expiresAt: new Date(windowEnd.getTime() + 24 * 60 * 60 * 1000),
      });
      if (count > rule.max) {
        const retryAfter = Math.max(1, Math.ceil((windowEnd.getTime() - at.getTime()) / 1000));
        log("warn", "leads.rate_limited", { code: rule.purpose });
        return fail(429, "RATE_LIMITED", "Too many requests. Please try again later.", undefined, { "retry-after": String(retryAfter) });
      }
    }
  } catch (error) {
    log("error", "leads.rate_limit_failed", { errorName: error instanceof Error ? error.name : "unknown" });
    return unavailable();
  }

  // 5. Validation (payload and Idempotency-Key).
  const parsed = parseLeadPayload(json);
  const key = request.headers.get("idempotency-key")?.trim() ?? "";
  const keyValid = IDEMPOTENCY_KEY.test(key);
  if (!parsed.ok || !keyValid) {
    const fields: FieldErrors = parsed.ok ? {} : parsed.fields;
    if (!keyValid) fields.idempotencyKey = "Send an Idempotency-Key header of 8 to 128 letters, digits, or - _ : .";
    return fail(422, "VALIDATION_ERROR", "Review the fields", fields);
  }
  const payload = parsed.data;
  if (isHoneypotHit(payload.honeypot)) {
    log("warn", "leads.honeypot");
    return fail(422, "VALIDATION_ERROR", "Review the fields", {});
  }

  try {
    // 6. Replay or conflict, before spending a Turnstile verification.
    const digest = payloadDigest(payload, secret);
    const existing = await findIdempotency(db, IDEMPOTENCY_SCOPE, key, now());
    if (existing) return replay(existing, digest);

    // 7. Turnstile, first attempt only. Provider failure fails closed.
    try {
      const ok = await (deps.verifyTurnstile ?? ((token: string, e: Env) => verifyTurnstile(token, e)))(payload.captchaToken, env);
      if (!ok) return fail(422, "VALIDATION_ERROR", "Review the fields", { captchaToken: "The spam check failed. Reload the page and try again." });
    } catch (error) {
      if (error instanceof TurnstileUnavailableError) {
        log("error", "leads.turnstile_unavailable");
        return unavailable();
      }
      throw error;
    }

    // 8. Re-validate the location against the public catalog gate. Read only, outside the transaction.
    let placementArea: string | undefined;
    if (payload.type === "ADVERTISER" && payload.placementId) {
      const found = env.ENABLE_PUBLIC_INVENTORY ? await findPublicPlacementById(db, payload.placementId, now()) : null;
      if (!found) {
        return fail(422, "VALIDATION_ERROR", "Review the fields", {
          placementId: "This location is no longer available. Choose another location or enter an area instead.",
        });
      }
      placementArea = found.area;
    }

    // 9. One transaction: idempotency claim, lead, outbox, audit, response. No network inside.
    const at = now();
    const committed = await (async () => {
      try {
        return await db.transaction(async (tx) => {
          const claimId = await claimIdempotency(tx, {
            scope: IDEMPOTENCY_SCOPE,
            key,
            payloadHash: digest,
            now: at,
            expiresAt: new Date(at.getTime() + IDEMPOTENCY_TTL_MS),
          });
          if (!claimId) throw new IdempotencyLostError();
          const created = await insertLead(tx, toLeadValues(payload, placementArea, at), deps.generateReference ?? generateReference);
          await enqueueOutbox(tx, {
            eventKey: `lead.created:${created.id}`,
            kind: "LEAD_CREATED",
            resourceId: created.id,
            recipientType: "STAFF",
          });
          if (payload.email) {
            await enqueueOutbox(tx, {
              eventKey: `lead.ack:${created.id}`,
              kind: "LEAD_ACK",
              resourceId: created.id,
              recipientType: "REQUESTER",
            });
          }
          await recordAuditEvent(tx, {
            actorType: "SYSTEM",
            entityType: "lead",
            entityId: created.id,
            action: "lead.created",
            metadata: { type: payload.type, channel: "public_form" },
            requestId,
          });
          const body = { data: { reference: created.reference, received: true }, requestId };
          await completeIdempotency(tx, claimId, 201, body);
          return { reference: created.reference, leadId: created.id };
        });
      } catch (error) {
        if (error instanceof IdempotencyLostError) return null;
        throw error;
      }
    })();

    if (committed === null) {
      // A concurrent request with the same key committed first. Serve its recorded outcome.
      const winner = await findIdempotency(db, IDEMPOTENCY_SCOPE, key, now());
      return winner ? replay(winner, digest) : unavailable();
    }

    const { reference, leadId } = committed;
    log("info", "leads.created", { reference });
    return {
      status: 201,
      body: { data: { reference, received: true }, requestId },
      headers: { "cache-control": "no-store", "x-request-id": requestId },
      leadId,
    };
  } catch (error) {
    log("error", "leads.create_failed", { errorName: error instanceof Error ? error.name : "unknown" });
    return unavailable();
  }
}

export function toLeadValues(p: LeadPayload, placementArea: string | undefined, at: Date): NewLead {
  const base = {
    type: p.type,
    name: p.name,
    organization: p.organization,
    normalizedEmail: p.email ?? null,
    phoneE164: p.phone ?? null,
    channelPreference: p.channel ?? null,
    brief: p.brief ?? null,
    utmSource: p.utm?.source ?? null,
    utmMedium: p.utm?.medium ?? null,
    utmCampaign: p.utm?.campaign ?? null,
    consentVersion: p.privacyVersion,
    consentAckAt: at,
    marketingOptInAt: p.marketingOptIn ? at : null,
  } satisfies NewLead;
  if (p.type === "ADVERTISER") {
    return {
      ...base,
      productInterest: p.interest,
      area: p.area ?? placementArea ?? null,
      placementId: p.placementId ?? null,
      requestedStart: p.preferredStart ?? null,
      requestedEnd: p.preferredEndExclusive ?? null,
      budgetRange: p.budgetRange ?? null,
    };
  }
  return {
    ...base,
    area: p.area,
    hostType: p.hostType,
    venueCategory: p.venueCategory,
    equipmentHoursDescription: p.equipmentHoursDescription ?? null,
    authorityClaim: p.authority ?? null,
  };
}

