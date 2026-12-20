import type { MetadataRoute } from "next";

/**
 * Canonical public marketing routes. /request-quote is included: it is a public, indexable conversion page
 * whose canonical URL ignores the optional ?placement prefill. /login, /admin, /portal, /api and the draft /privacy and
 * /terms pages are never listed.
 */
export const MARKETING_ROUTES = [
  "/",
  "/advertise",
  "/advertise/wall",
  "/advertise/screens",
  "/locations",
  "/partners",
  "/about",
  "/contact",
  "/request-quote",
] as const;

/** Pure sitemap builder. `placementSlugs` must already be the eligible published set (empty adds nothing). */
export function buildSitemap(origin: string, placementSlugs: readonly string[]): MetadataRoute.Sitemap {
  const marketing = MARKETING_ROUTES.map((path) => ({ url: path === "/" ? `${origin}/` : `${origin}${path}` }));
  const unique = [...new Set(placementSlugs)].sort();
  return [...marketing, ...unique.map((slug) => ({ url: `${origin}/locations/${slug}` }))];
}

export const DISALLOWED_ALWAYS = ["/admin", "/api", "/login", "/portal"] as const;

/**
 * robots.txt is a crawler hint, not access control. Admin and API routes are protected by authentication,
 * not by this file. Outside production everything is disallowed and no sitemap is advertised.
 */
export function buildRobots(appEnv: string, origin: string): MetadataRoute.Robots {
  if (appEnv !== "production") return { rules: [{ userAgent: "*", disallow: [...DISALLOWED_ALWAYS, "/"] }] };
  return { rules: [{ userAgent: "*", allow: "/", disallow: [...DISALLOWED_ALWAYS] }], sitemap: `${origin}/sitemap.xml` };
}
