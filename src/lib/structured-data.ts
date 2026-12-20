import { SITE_NAME } from "@/lib/seo";

/** Approved schema.org types only. No address, rating, price, Service, Product or Offer data. */
type Json = Record<string, unknown>;

export function organizationJsonLd(origin: string, contactEmail?: string): Json {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: SITE_NAME,
    url: origin,
    logo: `${origin}/icons/favicon-512.png`,
    ...(contactEmail ? { contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: contactEmail } } : {}),
  };
}

export function websiteJsonLd(origin: string): Json {
  return { "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: origin };
}

export function breadcrumbJsonLd(origin: string, trail: ReadonlyArray<readonly [name: string, path: string]>): Json {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map(([name, path], index) => ({ "@type": "ListItem", position: index + 1, name, item: `${origin}${path}` })),
  };
}

/** Questions and answers must be exactly what the page shows. */
export function faqJsonLd(faq: ReadonlyArray<readonly [question: string, answer: string]>): Json {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };
}

/** JSON for an inline script: escapes characters that could end the script element or break the parser. */
export function serializeJsonLd(data: Json): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
