import type { MetadataRoute } from "next";
import { getPublicPlacements } from "@/lib/catalog";
import { getAppEnv } from "@/lib/env";
import { getPublicEnv } from "@/lib/public-env";
import { resolveSiteOrigin } from "@/lib/seo";
import { buildSitemap } from "@/lib/sitemap";

// Eligible placements change without a deploy, so the sitemap is built per request.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = resolveSiteOrigin(getPublicEnv().NEXT_PUBLIC_SITE_URL, getAppEnv());
  const placements = await getPublicPlacements();
  return buildSitemap(origin, placements.map((p) => p.slug));
}
