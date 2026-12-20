import "server-only";
import { selectEmailAdapter } from "@/lib/adapters";
import type { Env } from "@/lib/env";
import type { LogSink } from "@/lib/logger";
import { LogEmailAdapter } from "./log";
import { ResendEmailAdapter, type FetchLike } from "./resend";
import type { EmailAdapter } from "./types";

export class EmailConfigError extends Error {
  constructor(readonly missing: string[]) {
    super(`Email is not configured: ${missing.join(", ")} required`);
    this.name = "EmailConfigError";
  }
}

type EmailEnv = Pick<Env, "APP_ENV" | "EMAIL_MODE" | "TURNSTILE_SECRET_KEY" | "RESEND_API_KEY" | "EMAIL_FROM" | "LEAD_NOTIFICATION_TO">;

/**
 * Fail closed: production never gets the log adapter (selectEmailAdapter throws), and resend mode
 * without its three settings throws instead of silently dropping mail. Only names are reported.
 */
export function createEmailAdapter(env: EmailEnv, deps: { fetch?: FetchLike; sink?: LogSink } = {}): EmailAdapter {
  const kind = selectEmailAdapter(env);
  if (kind === "log") return new LogEmailAdapter(env.APP_ENV, deps.sink);
  const missing = (["RESEND_API_KEY", "EMAIL_FROM", "LEAD_NOTIFICATION_TO"] as const).filter((name) => !env[name]);
  if (missing.length > 0) throw new EmailConfigError(missing);
  return new ResendEmailAdapter({ apiKey: env.RESEND_API_KEY!, from: env.EMAIL_FROM! }, deps.fetch);
}
