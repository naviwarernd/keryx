import "server-only";
import { z } from "zod";

/**
 * Server-only environment contract. Names mirror .env.example.
 * Parsing is lazy (getEnv) so `next build` needs no secrets, and every rule fails closed:
 * feature flags are true only for the literal string "true".
 */

export const APP_ENVS = ["development", "preview", "production", "test"] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export const CREATIVE_STORAGE_MODES = ["off", "test", "vercel-blob"] as const;
export type CreativeStorageMode = (typeof CREATIVE_STORAGE_MODES)[number];

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().min(1).optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const flag = z.preprocess((value) => value === "true", z.boolean());

// Cloudflare documents dummy Turnstile keys that start with 1x/2x/3x followed by zeros.
export const TURNSTILE_TEST_KEY = /^[123]x0{10,}/;

const envSchema = z
  .object({
    NODE_ENV: z.preprocess(emptyToUndefined, z.enum(["development", "production", "test"]).optional()),
    APP_ENV: z.preprocess(emptyToUndefined, z.enum(APP_ENVS).default("development")),
    APP_URL: z.preprocess(emptyToUndefined, z.url().default("http://localhost:3000")),
    NEXT_PUBLIC_SITE_URL: z.preprocess(emptyToUndefined, z.url().default("http://localhost:3000")),
    DATABASE_URL: optionalString,
    DATABASE_MIGRATION_URL: optionalString,
    BETTER_AUTH_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    BETTER_AUTH_URL: optionalUrl,
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,
    EMAIL_MODE: z.preprocess(emptyToUndefined, z.enum(["log", "resend"]).default("log")),
    RESEND_API_KEY: optionalString,
    EMAIL_FROM: optionalString,
    LEAD_NOTIFICATION_TO: optionalString,
    ENABLE_PUBLIC_LEADS: flag,
    ENABLE_PUBLIC_INVENTORY: flag,
    ENABLE_PILOT_PORTAL: flag,
    TURNSTILE_SECRET_KEY: optionalString,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: optionalString,
    RATE_LIMIT_HMAC_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    CRON_SECRET: z.preprocess(emptyToUndefined, z.string().min(32).optional()),
    NEXT_PUBLIC_WHATSAPP_NUMBER: z.preprocess(emptyToUndefined, z.string().regex(/^[1-9]\d{7,14}$/).optional()),
    NEXT_PUBLIC_CONTACT_EMAIL: z.preprocess(emptyToUndefined, z.email().optional()),
    BLOB_STORE_ID: optionalString,
    BLOB_READ_WRITE_TOKEN: optionalString,
    BLOB_WEBHOOK_PUBLIC_KEY: optionalString,
    // B6 creative storage. off (default) disables upload and download; test is the in-memory adapter (development/test only).
    CREATIVE_STORAGE_MODE: z.preprocess(emptyToUndefined, z.enum(CREATIVE_STORAGE_MODES).default("off")),
    // Refused while no reliable MP4 inspection path exists (ADR 0010). Any true value fails validation.
    CREATIVE_ALLOW_MP4: flag,
    // Failed and quarantined uploads become purgeable after this many days. Proposal range 7 to 30; awaiting founder approval (ADR 0010).
    CREATIVE_QUARANTINE_RETENTION_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(365).default(14)),
    // Lifetime of a scoped direct-upload token in seconds.
    CREATIVE_UPLOAD_TOKEN_TTL_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(60).max(900).default(600)),
    // Strict maker-checker (ADR 0014). Default false so a one-ADMIN pilot still works; recommended true in production once a second ADMIN exists.
    // PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF: the staff user who reported a payment cannot verify it.
    PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF: flag,
    // CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF: the staff user who overrode a scan for a creative cannot approve that creative.
    CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF: flag,
  })
  .superRefine((env, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    const production = env.APP_ENV === "production";

    // The advertiser portal is a Release B pilot feature. It may run in development, test and preview only.
    // Production keeps it off until B12 and explicit founder approval (see docs/adr/0007).
    if (env.ENABLE_PILOT_PORTAL && production) {
      fail("ENABLE_PILOT_PORTAL", "must be false in production until B12 and founder approval");
    }

    // Portal and admin write limits are keyed by an HMAC and silently skipped without this secret (checkAdminRateLimit). A deployed preview with
    // the portal on must not run unthrottled, so the secret is required there (found by the B11 rate limit tests; ADR 0014).
    if (env.ENABLE_PILOT_PORTAL && env.APP_ENV === "preview" && !env.RATE_LIMIT_HMAC_SECRET) {
      fail("RATE_LIMIT_HMAC_SECRET", "required when ENABLE_PILOT_PORTAL=true in preview (portal and admin write rate limits depend on it)");
    }
    if (env.ENABLE_PILOT_PORTAL && env.BETTER_AUTH_SECRET && env.RATE_LIMIT_HMAC_SECRET === env.BETTER_AUTH_SECRET) {
      fail("RATE_LIMIT_HMAC_SECRET", "must differ from BETTER_AUTH_SECRET");
    }

    // Previews never deliver live email: they may hold test data and share no real recipients.
    if (env.APP_ENV === "preview" && env.EMAIL_MODE === "resend") {
      fail("EMAIL_MODE", "resend is not allowed in preview; previews use log mode");
    }

    if (production) {
      if (!env.APP_URL.startsWith("https://")) fail("APP_URL", "must be https in production");
      if (!env.NEXT_PUBLIC_SITE_URL.startsWith("https://")) fail("NEXT_PUBLIC_SITE_URL", "must be https in production");
      if (env.EMAIL_MODE === "log") fail("EMAIL_MODE", "log mode is not allowed in production");
      if (env.EMAIL_MODE === "resend") {
        for (const name of ["RESEND_API_KEY", "EMAIL_FROM", "LEAD_NOTIFICATION_TO"] as const) {
          if (!env[name]) fail(name, "required when EMAIL_MODE=resend in production");
        }
      }
      if (
        (env.TURNSTILE_SECRET_KEY && TURNSTILE_TEST_KEY.test(env.TURNSTILE_SECRET_KEY)) ||
        (env.NEXT_PUBLIC_TURNSTILE_SITE_KEY && TURNSTILE_TEST_KEY.test(env.NEXT_PUBLIC_TURNSTILE_SITE_KEY))
      ) {
        fail("TURNSTILE_SECRET_KEY", "Turnstile test keys are not allowed in production");
      }
    }

    if (env.CREATIVE_ALLOW_MP4) {
      fail("CREATIVE_ALLOW_MP4", "MP4 is refused: no reliable inspection path exists (ADR 0010); keep false");
    }
    if (env.CREATIVE_STORAGE_MODE === "test" && (production || env.APP_ENV === "preview")) {
      fail("CREATIVE_STORAGE_MODE", "the test storage adapter is allowed only when APP_ENV is development or test");
    }
    if (env.CREATIVE_STORAGE_MODE === "vercel-blob") {
      for (const name of ["BLOB_STORE_ID", "BLOB_READ_WRITE_TOKEN", "BLOB_WEBHOOK_PUBLIC_KEY"] as const) {
        if (!env[name]) fail(name, "required when CREATIVE_STORAGE_MODE=vercel-blob");
      }
    }

    if (env.ENABLE_PUBLIC_LEADS) {
      const required = [
        "DATABASE_URL",
        "TURNSTILE_SECRET_KEY",
        "NEXT_PUBLIC_TURNSTILE_SITE_KEY",
        "RATE_LIMIT_HMAC_SECRET",
      ] as const;
      for (const name of required) {
        if (!env[name]) fail(name, "required when ENABLE_PUBLIC_LEADS=true");
      }
      if (env.BETTER_AUTH_SECRET && env.RATE_LIMIT_HMAC_SECRET === env.BETTER_AUTH_SECRET) {
        fail("RATE_LIMIT_HMAC_SECRET", "must differ from BETTER_AUTH_SECRET");
      }
      if (env.EMAIL_MODE === "resend") {
        for (const name of ["RESEND_API_KEY", "EMAIL_FROM", "LEAD_NOTIFICATION_TO"] as const) {
          if (!env[name]) fail(name, "required when EMAIL_MODE=resend and ENABLE_PUBLIC_LEADS=true");
        }
      }
    }

    if (env.ENABLE_PUBLIC_INVENTORY && !env.DATABASE_URL) {
      fail("DATABASE_URL", "required when ENABLE_PUBLIC_INVENTORY=true");
    }
  });

/** Every variable name the contract reads. Used by the .env.example sync test. */
export const ENV_KEYS: readonly string[] = Object.keys(envSchema.shape);

export type Env = z.infer<typeof envSchema>;

/** Thrown with variable names and rule messages only, never values. */
export class EnvError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration: ${issues.join("; ")}`);
    this.name = "EnvError";
  }
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(result.error.issues.map((issue) => `${issue.path.join(".") || "env"}: ${issue.message}`));
  }
  return result.data;
}

let cached: Env | undefined;

/** Lazily parses process.env once. Call at request time, not at module load. */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

/** Cheap APP_ENV read for code that must not depend on the full contract (for example, metadata). */
export function getAppEnv(): AppEnv {
  const value = process.env.APP_ENV;
  if (value === undefined || value === "") return "development";
  const parsed = z.enum(APP_ENVS).safeParse(value);
  if (!parsed.success) throw new EnvError(["APP_ENV: must be one of " + APP_ENVS.join(", ")]);
  return parsed.data;
}

/** Shared flag accessor: true only for the literal "true", identical to the ENABLE_PUBLIC_INVENTORY schema rule. */
export function isPublicInventoryEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return flag.parse(source.ENABLE_PUBLIC_INVENTORY) === true;
}

/** Shared flag accessor for public lead capture: true only for the literal "true". */
export function isPublicLeadsEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return flag.parse(source.ENABLE_PUBLIC_LEADS) === true;
}

/**
 * Server-side advertiser portal gate. Fails closed: true only for the literal "true" AND an APP_ENV that is
 * development, test or preview. Production always reads as off, even if env validation was never run.
 * Every portal route, page and action calls this before any database read.
 */
export function isPilotPortalEnabled(source: Record<string, string | undefined> = process.env): boolean {
  if (flag.parse(source.ENABLE_PILOT_PORTAL) !== true) return false;
  const appEnv = source.APP_ENV === undefined || source.APP_ENV === "" ? "development" : source.APP_ENV;
  return appEnv === "development" || appEnv === "test" || appEnv === "preview";
}

/** "invalid" is a read-only result: a set but unrecognised or disallowed value. It is never a valid configuration. */
export type ResolvedCreativeStorageMode = CreativeStorageMode | "invalid";

/**
 * Creative storage mode with a fail-closed read. Unset, empty or the literal "off" is off (the only state where the deprecated manual
 * override is honoured). The literal "vercel-blob" and, in development or test only, "test" are on. Any other non-empty value, including
 * "test" in preview or production, is "invalid": uploads stay disabled and the B5 gate demands real approvals, so it can never fall back to off.
 */
export function getCreativeStorageMode(source: Record<string, string | undefined> = process.env): ResolvedCreativeStorageMode {
  const appEnv = source.APP_ENV === undefined || source.APP_ENV === "" ? "development" : source.APP_ENV;
  const raw = source.CREATIVE_STORAGE_MODE;
  if (raw === undefined || raw === "" || raw === "off") return "off";
  if (raw === "vercel-blob") return "vercel-blob";
  if (raw === "test" && (appEnv === "development" || appEnv === "test")) return "test";
  return "invalid";
}

/** Strict maker-checker for payments. True only for the literal "true"; fails closed to the lenient default otherwise (ADR 0014). */
export function paymentVerifyRequiresDifferentStaff(source: Record<string, string | undefined> = process.env): boolean {
  return flag.parse(source.PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF) === true;
}

/** Strict separation for creatives: the admin who overrode a scan cannot also approve that file. True only for the literal "true" (ADR 0014). */
export function creativeApproveRequiresDifferentStaff(source: Record<string, string | undefined> = process.env): boolean {
  return flag.parse(source.CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF) === true;
}
