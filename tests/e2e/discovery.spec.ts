import { expect, test } from "@playwright/test";

// This suite runs against a build with APP_ENV=preview (non-production) and all flags off.
// A production-mode run needs a separate build with an https NEXT_PUBLIC_SITE_URL, which is covered by the
// pure builder unit tests (src/lib/discovery.test.ts) rather than a second e2e server.

test("robots.txt disallows everything outside production and names no sitemap", async ({ request }) => {
  const res = await request.get("/robots.txt");
  expect(res.status()).toBe(200);
  const body = await res.text();
  for (const path of ["/admin", "/api", "/login", "/"]) expect(body).toContain(`Disallow: ${path}\n`);
  expect(body.toLowerCase()).not.toContain("sitemap");
});

test("sitemap lists canonical public routes only, from the configured origin", async ({ request, baseURL }) => {
  const res = await request.get("/sitemap.xml", { headers: { Host: "evil.example" } });
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).not.toContain("evil.example");
  for (const path of ["", "/advertise", "/advertise/wall", "/advertise/screens", "/locations", "/partners", "/about", "/contact", "/request-quote"]) {
    expect(body).toContain(`<loc>${baseURL}${path}${path === "" ? "/" : ""}</loc>`);
  }
  for (const hidden of ["/admin", "/api", "/login", "/privacy", "/terms"]) expect(body).not.toContain(`${hidden}<`);
  // Flag off: no placement URLs.
  expect(body).not.toContain("/locations/");
});

test("non-production pages are noindex in meta and header, with canonical, social tags and JSON-LD", async ({ page, baseURL }) => {
  const response = await page.goto("/advertise/wall");
  expect(response?.headers()["x-robots-tag"]).toContain("noindex");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${baseURL}/advertise/wall`);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", `${baseURL}/opengraph-image`);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  const types = await page.locator('script[type="application/ld+json"]').evaluateAll((nodes) => nodes.map((n) => JSON.parse(n.textContent ?? "{}")["@type"]));
  expect(types).toEqual(["Organization", "WebSite", "BreadcrumbList"]);
});

test("home has FAQPage JSON-LD that matches the visible questions", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Keryx | Wall & Digital Screen Advertising in Greater Accra");
  const faq = await page.locator('script[type="application/ld+json"]').evaluateAll((nodes) => nodes.map((n) => JSON.parse(n.textContent ?? "{}")).find((d) => d["@type"] === "FAQPage"));
  const visible = await page.locator("#faq-heading ~ div summary, section[aria-labelledby=faq-heading] summary").allTextContents();
  expect(faq.mainEntity.map((q: { name: string }) => q.name)).toEqual(visible);
});

test("icons and the social image are served", async ({ request }) => {
  for (const path of ["/icons/favicon.svg", "/icons/favicon.ico", "/icons/apple-touch-icon.png", "/opengraph-image", "/twitter-image"]) {
    expect((await request.get(path)).status(), path).toBe(200);
  }
  expect((await request.get("/opengraph-image")).headers()["content-type"]).toBe("image/png");
});

test("unknown routes show the branded not-found page with a link home", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "We can't find that page" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the home page" })).toHaveAttribute("href", "/");
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", /noindex/);
});
