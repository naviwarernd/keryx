import { describe, expect, it } from "vitest";
import { HOME_FAQ } from "./home-faq";
import { DEFAULT_TITLE, pageMetadata, resolveSiteOrigin, robotsFor } from "./seo";
import { DISALLOWED_ALWAYS, MARKETING_ROUTES, buildRobots, buildSitemap } from "./sitemap";
import { breadcrumbJsonLd, faqJsonLd, organizationJsonLd, serializeJsonLd, websiteJsonLd } from "./structured-data";

const ORIGIN = "https://keryx.example";

describe("resolveSiteOrigin", () => {
  it("normalizes to the origin and drops any path or trailing slash", () => {
    expect(resolveSiteOrigin("https://keryx.example/", "production")).toBe(ORIGIN);
    expect(resolveSiteOrigin("https://keryx.example/some/path", "preview")).toBe(ORIGIN);
  });
  it("requires https in production only", () => {
    expect(() => resolveSiteOrigin("http://keryx.example", "production")).toThrow();
    expect(resolveSiteOrigin("http://localhost:3000", "development")).toBe("http://localhost:3000");
    expect(resolveSiteOrigin("http://127.0.0.1:3100", "preview")).toBe("http://127.0.0.1:3100");
  });
});

describe("pageMetadata and robots per environment", () => {
  it("builds a unique title, description and canonical path", () => {
    const m = pageMetadata({ title: "Contact", description: "How to contact Keryx.", path: "/contact" });
    expect(m.title).toBe("Contact");
    expect(m.alternates?.canonical).toBe("/contact");
    expect(m.openGraph).toMatchObject({ title: "Contact | Keryx", url: "/contact", siteName: "Keryx" });
    expect(m.twitter).toMatchObject({ card: "summary_large_image" });
    // Robots stay with the layout so each environment decides once.
    expect(m.robots).toBeUndefined();
  });
  it("uses an absolute title for the home page", () => {
    const m = pageMetadata({ title: DEFAULT_TITLE, description: "d", path: "/", absoluteTitle: true });
    expect(m.title).toEqual({ absolute: "Keryx | Wall & Digital Screen Advertising in Greater Accra" });
  });
  it("allows indexing only in production", () => {
    expect(robotsFor("production")).toMatchObject({ index: true });
    for (const env of ["development", "preview", "test", "unknown"]) expect(robotsFor(env)).toMatchObject({ index: false, follow: false });
  });
});

describe("buildSitemap", () => {
  it("lists marketing routes and eligible placements only", () => {
    const urls = buildSitemap(ORIGIN, ["b-wall", "a-screen"]).map((e) => e.url);
    expect(urls).toEqual([...MARKETING_ROUTES.map((p) => (p === "/" ? `${ORIGIN}/` : `${ORIGIN}${p}`)), `${ORIGIN}/locations/a-screen`, `${ORIGIN}/locations/b-wall`]);
    for (const hidden of ["/login", "/admin", "/portal", "/api", "/privacy", "/terms"]) expect(urls.some((u) => u.includes(hidden))).toBe(false);
  });
  it("adds no placement URLs for an empty catalog and de-duplicates", () => {
    expect(buildSitemap(ORIGIN, [])).toHaveLength(MARKETING_ROUTES.length);
    expect(buildSitemap(ORIGIN, ["x", "x"])).toHaveLength(MARKETING_ROUTES.length + 1);
  });
});

describe("buildRobots", () => {
  it("production allows crawling, blocks private routes and names the sitemap", () => {
    const r = buildRobots("production", ORIGIN);
    expect(r.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    expect(r.rules).toEqual([{ userAgent: "*", allow: "/", disallow: [...DISALLOWED_ALWAYS] }]);
    expect(DISALLOWED_ALWAYS).toContain("/portal");
  });
  it.each(["development", "preview", "test"])("%s disallows everything and has no sitemap", (env) => {
    const r = buildRobots(env, "http://localhost:3000");
    expect(r.sitemap).toBeUndefined();
    expect(r.rules).toEqual([{ userAgent: "*", disallow: ["/admin", "/api", "/login", "/portal", "/"] }]);
  });
});

describe("structured data", () => {
  const allowed = {
    Organization: ["@context", "@type", "name", "url", "logo", "contactPoint"],
    WebSite: ["@context", "@type", "name", "url"],
  };
  it("Organization and WebSite carry only approved fields", () => {
    const org = organizationJsonLd(ORIGIN);
    expect(Object.keys(org).every((k) => allowed.Organization.includes(k))).toBe(true);
    expect(org).not.toHaveProperty("contactPoint");
    const withEmail = organizationJsonLd(ORIGIN, "hello@keryx.example");
    expect(withEmail.contactPoint).toEqual({ "@type": "ContactPoint", contactType: "customer support", email: "hello@keryx.example" });
    expect(Object.keys(websiteJsonLd(ORIGIN)).every((k) => allowed.WebSite.includes(k))).toBe(true);
    for (const data of [org, withEmail, websiteJsonLd(ORIGIN)]) {
      expect(JSON.stringify(data)).not.toMatch(/address|rating|price|offer|sameAs|telephone/i);
    }
  });
  it("BreadcrumbList positions and absolute urls", () => {
    const b = breadcrumbJsonLd(ORIGIN, [["Home", "/"], ["Advertise", "/advertise"]]);
    expect(b.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Home", item: `${ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Advertise", item: `${ORIGIN}/advertise` },
    ]);
  });
  it("FAQPage mirrors the visible FAQ exactly", () => {
    const f = faqJsonLd(HOME_FAQ) as { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
    expect(f.mainEntity.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(HOME_FAQ.map(([q, a]) => [q, a]));
  });
  it("serialization escapes script breakouts and still parses to the same value", () => {
    const data = { "@type": "Thing", name: "</script><script>alert(1)</script> & \u2028\u2029 <!--" };
    const out = serializeJsonLd(data);
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(out)).toEqual(data);
  });
});

describe("health route discovery", () => {
  it("is never in the sitemap and robots disallows /api in every environment", () => {
    expect(buildSitemap("https://example.test", []).some((e) => e.url.includes("/api"))).toBe(false);
    for (const env of ["production", "preview", "development"]) {
      const rules = buildRobots(env, "https://example.test").rules;
      expect(JSON.stringify(rules)).toContain("/api");
    }
  });
});
