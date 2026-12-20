import type { z } from "zod";
import type { leadPayloadSchema } from "./schema";

/** Privacy notice versions a submission may acknowledge. Add the new version here when the notice changes. */
export const ACCEPTED_PRIVACY_VERSIONS = ["v1"] as const;

/** Hard cap on the request body, in bytes (16 KiB). Larger bodies get 413 without being parsed. */
export const MAX_BODY_BYTES = 16 * 1024;

export const IDEMPOTENCY_SCOPE = "leads.create";
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export const RATE_LIMITS = [
  { purpose: "lead:15m", windowMs: 15 * 60 * 1000, max: 5 },
  { purpose: "lead:1d", windowMs: 24 * 60 * 60 * 1000, max: 20 },
] as const;
export type RateLimitRule = { purpose: string; windowMs: number; max: number };

/** Validated, normalized payload (captcha token and honeypot included). */
export type LeadPayload = z.infer<typeof leadPayloadSchema>;

export type FieldErrors = Record<string, string>;

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "MALFORMED_JSON"
  | "PAYLOAD_TOO_LARGE"
  | "ORIGIN_NOT_ALLOWED"
  | "RATE_LIMITED"
  | "IDEMPOTENCY_CONFLICT"
  | "SERVICE_UNAVAILABLE";

export type ServiceResult = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  /** Set only for a freshly created lead (not for replays), so the route can start delivery after commit. */
  leadId?: string;
};

export type LeadCreated = { reference: string; received: true };
