import type { Metadata } from "next";

/** Indexing is allowed only when APP_ENV is exactly "production". */
export function robotsFor(appEnv: string): NonNullable<Metadata["robots"]> {
  return appEnv === "production" ? { index: true, follow: true } : { index: false, follow: false };
}

/** Draft legal pages stay out of search results in every environment until the founder approves them. */
export const DRAFT_ROBOTS: NonNullable<Metadata["robots"]> = { index: false, follow: false };

export const SITE_NAME = "Keryx";
export const DEFAULT_TITLE = "Keryx | Wall & Digital Screen Advertising in Greater Accra";
export const DEFAULT_DESCRIPTION =
  "Keryx is building a local advertising network in Greater Accra, connecting businesses with proposed wall placements and indoor digital screens.";
export const OG_IMAGE_ALT = "Keryx logo on a midnight background";

/**
 * The public origin comes only from NEXT_PUBLIC_SITE_URL, never from a request Host header.
 * In production it must be https. Returns the origin without a trailing slash.
 */
export function resolveSiteOrigin(siteUrl: string, appEnv: string): string {
  const url = new URL(siteUrl);
  if (appEnv === "production" && url.protocol !== "https:") {
    throw new Error("NEXT_PUBLIC_SITE_URL must be https in production");
  }
  return url.origin;
}

/**
 * Per-page metadata with a unique title and description and a canonical path (resolved against metadataBase).
 * Robots are inherited from the root layout, so every non-production environment stays noindex.
 * The Open Graph and Twitter images are the root opengraph-image / twitter-image routes, repeated here because
 * a page-level openGraph or twitter object replaces the ones from the layout.
 */
const OG_IMAGE = { url: "/opengraph-image", width: 1200, height: 630, alt: OG_IMAGE_ALT };

export function pageMetadata(input: { title: string; description: string; path: string; absoluteTitle?: boolean }): Metadata {
  const fullTitle = input.absoluteTitle ? input.title : `${input.title} | ${SITE_NAME}`;
  return {
    title: input.absoluteTitle ? { absolute: input.title } : input.title,
    description: input.description,
    alternates: { canonical: input.path },
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_GH", title: fullTitle, description: input.description, url: input.path, images: [OG_IMAGE] },
    twitter: { card: "summary_large_image", title: fullTitle, description: input.description, images: [{ url: "/twitter-image", alt: OG_IMAGE_ALT }] },
  };
}
