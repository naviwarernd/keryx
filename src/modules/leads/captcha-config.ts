import "server-only";
import { getAppEnv, TURNSTILE_TEST_KEY } from "@/lib/env";
import { getPublicEnv } from "@/lib/public-env";

/**
 * What the browser form does about the spam check.
 * - widget: render Cloudflare Turnstile with the site key (the only place its script loads).
 * - test: a Cloudflare dummy site key outside production. No script, no network: the form sends the
 *   documented test token, which only the offline test adapter accepts (see src/lib/turnstile.ts).
 */
export type CaptchaConfig = { mode: "widget"; siteKey: string } | { mode: "test" };

/** Null means the form cannot be completed safely (no site key, or a dummy key in production), so it stays closed. */
export function getCaptchaConfig(): CaptchaConfig | null {
  const siteKey = getPublicEnv().NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  if (!siteKey) return null;
  if (TURNSTILE_TEST_KEY.test(siteKey)) return getAppEnv() === "production" ? null : { mode: "test" };
  return { mode: "widget", siteKey };
}
