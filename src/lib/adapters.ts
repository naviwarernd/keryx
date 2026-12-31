import "server-only";
import { TURNSTILE_TEST_KEY, type CreativeStorageMode, type Env } from "./env";

/**
 * Selects the email and anti-spam adapters. Test adapters (log-only email, Turnstile dummy keys)
 * never send or verify anything real, so they must be impossible in production.
 */

export type EmailAdapterKind = "log" | "resend";
export type AntiSpamAdapterKind = "test" | "turnstile";

export class TestAdapterInProductionError extends Error {
  constructor(adapter: string) {
    super(`The ${adapter} test adapter cannot be used when APP_ENV=production`);
    this.name = "TestAdapterInProductionError";
  }
}

type AdapterEnv = Pick<Env, "APP_ENV" | "EMAIL_MODE" | "TURNSTILE_SECRET_KEY">;

export function selectEmailAdapter(env: AdapterEnv): EmailAdapterKind {
  if (env.EMAIL_MODE === "log" && env.APP_ENV === "production") throw new TestAdapterInProductionError("email log");
  return env.EMAIL_MODE;
}

export function selectAntiSpamAdapter(env: AdapterEnv): AntiSpamAdapterKind {
  const isTest = !!env.TURNSTILE_SECRET_KEY && TURNSTILE_TEST_KEY.test(env.TURNSTILE_SECRET_KEY);
  if (isTest && env.APP_ENV === "production") throw new TestAdapterInProductionError("Turnstile");
  return isTest ? "test" : "turnstile";
}

export type CreativeStorageAdapterKind = "test" | "vercel-blob";
export type MalwareScannerKind = "test" | "not-configured";

/**
 * Creative storage adapter. null means storage is off (upload and download disabled, fail closed).
 * The in-memory test adapter holds bytes in process memory with no durability, so it is refused everywhere except development and test.
 */
export function selectCreativeStorageAdapter(env: Pick<Env, "APP_ENV"> & { CREATIVE_STORAGE_MODE: CreativeStorageMode }): CreativeStorageAdapterKind | null {
  if (env.CREATIVE_STORAGE_MODE === "off") return null;
  if (env.CREATIVE_STORAGE_MODE === "test" && env.APP_ENV !== "development" && env.APP_ENV !== "test") {
    throw new TestAdapterInProductionError("creative storage");
  }
  return env.CREATIVE_STORAGE_MODE;
}

/**
 * Malware scanner. No real scanner is wired (ADR 0010), so everything except the test adapter reports "not configured",
 * and a not-configured scanner never releases an asset from quarantine.
 */
export function selectMalwareScanner(env: Pick<Env, "APP_ENV"> & { CREATIVE_STORAGE_MODE: CreativeStorageMode }): MalwareScannerKind {
  return selectCreativeStorageAdapter(env) === "test" ? "test" : "not-configured";
}
