import { JsonLd } from "@/components/JsonLd";
import { getAppEnv } from "@/lib/env";
import { getPublicEnv } from "@/lib/public-env";
import { resolveSiteOrigin } from "@/lib/seo";
import { breadcrumbJsonLd } from "@/lib/structured-data";

/** BreadcrumbList for a nested page. The first item is always Home. */
export function BreadcrumbJsonLd({ trail }: { trail: ReadonlyArray<readonly [name: string, path: string]> }) {
  const origin = resolveSiteOrigin(getPublicEnv().NEXT_PUBLIC_SITE_URL, getAppEnv());
  return <JsonLd data={breadcrumbJsonLd(origin, [["Home", "/"], ...trail])} />;
}
