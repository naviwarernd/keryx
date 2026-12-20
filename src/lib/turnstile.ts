import "server-only";
import { selectAntiSpamAdapter } from "./adapters";
import type { Env } from "./env";

/**
 * Cloudflare Turnstile server-side verification. Any transport or provider failure throws
 * TurnstileUnavailableError so callers fail closed. A rejected token returns false.
 */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_TIMEOUT_MS = 5_000;

export class TurnstileUnavailableError extends Error {
  constructor() {
    super("Turnstile verification is unavailable");
    this.name = "TurnstileUnavailableError";
  }
}

export type TurnstileEnv = Pick<Env, "APP_ENV" | "EMAIL_MODE" | "TURNSTILE_SECRET_KEY">;

export async function verifyTurnstile(
  token: string,
  env: TurnstileEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const secret = env.TURNSTILE_SECRET_KEY;
  if (!secret) throw new TurnstileUnavailableError();

  // Throws in production when a Turnstile dummy key is configured, so the test adapter can never run there.
  if (selectAntiSpamAdapter(env) === "test") {
    // Cloudflare dummy secrets: 1x... always passes, other prefixes always fail. No network call.
    return secret.startsWith("1x") && token.length > 0;
  }

  let response: Response;
  try {
    response = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret, response: token }).toString(),
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new TurnstileUnavailableError();
  }
  if (!response.ok) throw new TurnstileUnavailableError();
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    throw new TurnstileUnavailableError();
  }
  if (typeof json !== "object" || json === null || typeof (json as { success?: unknown }).success !== "boolean") {
    throw new TurnstileUnavailableError();
  }
  const result = json as { success: boolean; "error-codes"?: unknown };
  if (result.success) return true;
  // internal-error and similar provider-side codes are failures of the service, not of the visitor.
  const codes = Array.isArray(result["error-codes"]) ? (result["error-codes"] as unknown[]) : [];
  if (codes.some((c) => c === "internal-error" || c === "missing-input-secret" || c === "invalid-input-secret")) {
    throw new TurnstileUnavailableError();
  }
  return false;
}
