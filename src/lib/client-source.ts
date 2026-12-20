import "server-only";
import { createHmac } from "node:crypto";

/**
 * Trusted client source for rate limiting.
 *
 * Trust assumption: the app runs on Vercel, whose edge overwrites `x-real-ip` and
 * `x-vercel-forwarded-for` with the connecting client address, so a visitor cannot spoof them.
 * `x-forwarded-for` is NEVER read, because anything before the platform's own hop is client supplied.
 * If the app is hosted anywhere else, put a proxy in front that sets x-real-ip, or all requests
 * share the "unknown" bucket. That only holds when the headers are absent: if a non-Vercel host
 * forwards client-supplied values, a visitor can rotate them and bypass the limit. Deploy on Vercel
 * only, or strip both headers at your proxy. IPv6 addresses are bucketed by their /64 prefix.
 */
export function trustedSource(headers: Headers): string {
  const value = (headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip") ?? "").trim();
  if (value.length === 0 || value.length > 64) return "unknown";
  return value.includes(":") ? ipv6Prefix64(value) : value;
}

/** First four hextets of an IPv6 address (the /64 a single subscriber can rotate within). */
function ipv6Prefix64(address: string): string {
  const bare = address.split("%")[0]!.toLowerCase();
  if (bare.startsWith("::ffff:") && bare.includes(".")) return bare.slice(7); // IPv4-mapped
  const halves = bare.split("::");
  if (halves.length > 2) return bare;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? Array(Math.max(0, 8 - head.length - tail.length)).fill("0") : [];
  const groups = [...head, ...fill, ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return bare;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Keyed hash of a source identifier. The raw address is never stored or logged. */
export function hmacHex(secret: string, domain: string, value: string): string {
  return createHmac("sha256", secret).update(`${domain}\u0000${value}`).digest("hex");
}
