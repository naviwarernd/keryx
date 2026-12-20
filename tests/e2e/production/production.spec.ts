import { expect, test } from "@playwright/test";

// APP_ENV=production build served over plain http at 127.0.0.1 (scripts/e2e-production-server.ts).
// The app believes its origin is https://keryx.example.test. Only the request API is used: the production CSP
// carries upgrade-insecure-requests, so a browser page would try to load subresources over https.
const ORIGIN = "https://keryx.example.test";

test("robots.txt allows public routes, disallows private ones and names the https sitemap", async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.status()).toBe(200);
  const body = await response.text();
  expect(body).toContain("Allow: /\n");
  for (const path of ["/admin", "/api", "/login"]) expect(body).toContain(`Disallow: ${path}\n`);
  expect(body).not.toMatch(/^Disallow: \/$/m);
  expect(body).toContain(`Sitemap: ${ORIGIN}/sitemap.xml`);
});

test("sitemap lists only canonical https public routes", async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.status()).toBe(200);
  const urls = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1] ?? "");
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) {
    expect(url.startsWith(`${ORIGIN}/`), url).toBe(true);
    expect(url, url).not.toMatch(/\/(admin|login|api)(\/|$)/);
    expect(url, url).not.toContain("?");
  }
  expect(urls).toContain(`${ORIGIN}/`);
  expect(urls).toContain(`${ORIGIN}/request-quote`);
});

test("public pages are indexable: no noindex meta and no noindex header", async ({ request }) => {
  for (const path of ["/", "/about", "/advertise", "/contact", "/request-quote"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()["x-robots-tag"] ?? "", path).not.toContain("noindex");
    const html = await response.text();
    expect(html, path).not.toMatch(/<meta[^>]+name="robots"[^>]+noindex/i);
  }
});

test("production security headers: HSTS, upgrade-insecure-requests and the fixed set", async ({ request }) => {
  // HSTS is asserted as a header only. Browsers ignore it over http, and this run has no TLS.
  for (const path of ["/", "/request-quote", "/login", "/robots.txt", "/does-not-exist"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["strict-transport-security"], path).toBe("max-age=31536000");
    expect(headers["content-security-policy"], path).toContain("default-src 'self'");
    expect(headers["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"], path).toContain("object-src 'none'");
    expect(headers["content-security-policy"], path).toContain("upgrade-insecure-requests");
    expect(headers["x-content-type-options"], path).toBe("nosniff");
    expect(headers["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
    expect(headers["x-frame-options"], path).toBe("DENY");
    expect(headers["cross-origin-opener-policy"], path).toBe("same-origin");
    expect(headers["permissions-policy"], path).toContain("camera=()");
    expect(headers["x-robots-tag"], path).toBeUndefined();
    expect(headers["x-powered-by"], path).toBeUndefined();
  }
});

test("lead API is closed with 503 while ENABLE_PUBLIC_LEADS is false", async ({ request }) => {
  const response = await request.post("/api/v1/leads", { data: {} });
  expect(response.status()).toBe(503);
  expect((await response.json()).error.code).toBe("SERVICE_UNAVAILABLE");
});

test("GET /api/health is minimal, no-store and noindex (503 here: this run has no database)", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(503);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["x-robots-tag"]).toContain("noindex");
  const body = await response.json();
  expect(Object.keys(body).sort()).toEqual(["appEnv", "db", "status", "version"]);
  expect(body).toMatchObject({ status: "degraded", appEnv: "production", db: false });
  expect(JSON.stringify(body)).not.toMatch(/postgres|secret|placeholder-not-a-real-key/i);
});
