import "server-only";
import { createHmac } from "node:crypto";

/**
 * Trusted client source for rate limiting.
 *
 * Trust assumption: the app runs on Vercel, whose edge overwrites `x-real-ip` and
 * `x-vercel-forwarded-for` with the connecting client address, so a visitor cannot spoof them.
 * `x-forwarded-for` is NEVER read, because anything before the platform's own hop is client supplied.
 * If the app is hosted anywhere else, put a proxy in front that sets x-real-ip, or all requests
 * share the "unknown" bucket (which fails safe: stricter limits, never a bypass).
 */
export function trustedSource(headers: Headers): string {
  const value = (headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip") ?? "").trim();
  return value.length > 0 && value.length <= 64 ? value : "unknown";
}

/** Keyed hash of a source identifier. The raw address is never stored or logged. */
export function hmacHex(secret: string, domain: string, value: string): string {
  return createHmac("sha256", secret).update(`${domain}\u0000${value}`).digest("hex");
}
