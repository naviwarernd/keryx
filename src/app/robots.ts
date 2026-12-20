import type { MetadataRoute } from "next";
import { getAppEnv } from "@/lib/env";
import { getPublicEnv } from "@/lib/public-env";
import { resolveSiteOrigin } from "@/lib/seo";
import { buildRobots } from "@/lib/sitemap";

export default function robots(): MetadataRoute.Robots {
  return buildRobots(getAppEnv(), resolveSiteOrigin(getPublicEnv().NEXT_PUBLIC_SITE_URL, getAppEnv()));
}
