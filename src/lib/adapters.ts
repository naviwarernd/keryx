import "server-only";
import { TURNSTILE_TEST_KEY, type Env } from "./env";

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
