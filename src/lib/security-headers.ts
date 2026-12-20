/**
 * Security response headers, built from the environment so they can be unit tested.
 * Used by next.config.ts headers(). No "server-only" import: next.config.ts loads this file.
 *
 * CSP decision (Next 16.5.3, docs: app/guides/content-security-policy): a per-request nonce needs a proxy
 * and forces every page to render dynamically, which would disable static rendering and ISR for the public
 * site. The public pages are static, so the policy is a static header. Next.js emits inline bootstrap
 * scripts for hydration, so script-src carries 'unsafe-inline' in production. That is the documented
 * reason; the remaining directives (no remote script hosts but Cloudflare Turnstile, object-src none,
 * base-uri self, form-action self, frame-ancestors none) limit what an injected script could do.
 * Revisit with nonces or SRI hashes if the site ever renders user-supplied HTML.
 */

export type HeaderEntry = { key: string; value: string };
export type HeaderRule = { source: string; headers: HeaderEntry[] };

export type SecurityHeaderOptions = {
  /** APP_ENV. Only "production" gets HSTS, upgrade-insecure-requests and indexing. */
  appEnv: string | undefined;
  /** NODE_ENV === "development": React refresh and HMR need eval and a websocket. */
  development?: boolean;
};

const TURNSTILE = "https://challenges.cloudflare.com";

export function buildCsp({ appEnv, development = false }: SecurityHeaderOptions): string {
  const directives = [
    "default-src 'self'",
    // 'unsafe-inline': Next.js inline hydration scripts on statically rendered pages (see file comment).
    `script-src 'self' 'unsafe-inline'${development ? " 'unsafe-eval'" : ""} ${TURNSTILE}`,
    // Inline style attributes come from React style props and Next.js.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    // Turnstile's documented CSP lists connect-src for its challenge requests.
    `connect-src 'self'${development ? " ws: wss:" : ""} ${TURNSTILE}`,
    `frame-src ${TURNSTILE}`,
    "form-action 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ];
  if (appEnv === "production") directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

export const PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=(), payment=(), usb=()";

/** Paths whose responses depend on a session or hold private data. */
export const NO_STORE_SOURCES = [
  "/admin",
  "/admin/:path*",
  "/login",
  "/api/v1/admin/:path*",
  "/api/v1/portal/:path*",
  "/portal",
  "/portal/:path*",
  "/api/auth/:path*",
  "/api/cron/:path*",
] as const;

export function buildHeaderRules(options: SecurityHeaderOptions): HeaderRule[] {
  const global: HeaderEntry[] = [
    { key: "Content-Security-Policy", value: buildCsp(options) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: PERMISSIONS_POLICY },
    { key: "X-Frame-Options", value: "DENY" },
    // Google sign-in is a top-level redirect, not a popup, so same-origin isolation does not break it.
    // If a popup based flow is ever added, relax this to same-origin-allow-popups.
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ];
  // HSTS only in production: a preview or local host must not pin browsers to https.
  // No includeSubDomains or preload: those are irreversible-ish and need an owner decision about subdomains.
  if (options.appEnv === "production") {
    global.push({ key: "Strict-Transport-Security", value: "max-age=31536000" });
  }
  // Outside production every response also carries noindex (fails closed: only APP_ENV=production indexes).
  if (options.appEnv !== "production") global.push({ key: "X-Robots-Tag", value: "noindex, nofollow" });

  const noStore = [{ key: "Cache-Control", value: "private, no-store" }];
  return [
    { source: "/:path*", headers: global },
    ...NO_STORE_SOURCES.map((source) => ({ source, headers: noStore })),
    // Portal pages are never indexed, in any environment (production included).
    { source: "/portal/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
    // The invitation token arrives in the URL fragment, which is not sent in Referer; no-referrer is defense in depth.
    { source: "/portal/accept", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
  ];
}
