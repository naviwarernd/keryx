import { expect, test } from "@playwright/test";
import { RELEASE_B_REGISTRY } from "../helpers/release-b-registry";
import { enumerateReleaseB, fillParams } from "../helpers/route-enumerator";

// Flags off, no database (the default app on port 3100). The route list comes from src/app (tests/helpers/route-enumerator.ts),
// so a Release B route added later is requested here automatically; tests/unit/release-b-route-coverage.test.ts fails when it has no registry entry.
const NIL = "00000000-0000-4000-8000-000000000000";
const origin = { origin: "http://127.0.0.1:3100" };

const routes = enumerateReleaseB();
const apiRoutes = routes.filter((r) => r.kind === "api");
const pages = routes.filter((r) => r.kind === "page");

test("every Release B route handler is a 404 with the flag off, for every method, with private no-store", async ({ request }) => {
  let requested = 0;
  for (const route of apiRoutes) {
    for (const method of route.members) {
      const spec = RELEASE_B_REGISTRY[`${method} ${route.route}`];
      expect(spec, `${method} ${route.route} has no registry entry`).toBeTruthy();
      const url = `/${fillParams(route.route, NIL)}`;
      const headers = spec!.family === "cron" ? { authorization: `Bearer ${"c".repeat(40)}` } : spec!.family.endsWith("upload") ? { authorization: "Bearer x" } : origin;
      const response = await request.fetch(url, { method, headers, data: method === "GET" ? undefined : {} });
      expect(response.status(), `${method} ${url}`).toBe(404);
      expect(response.headers()["cache-control"], `${method} ${url}`).toContain("no-store");
      expect(await response.text(), `${method} ${url}`).not.toMatch(/stack|SELECT |postgres|at \w+ \(/i);
      requested++;
    }
  }
  expect(requested).toBeGreaterThan(70);
});

test("every Release B page is a 404 or the sign-in redirect with the flag off, never page content", async ({ page }) => {
  expect(pages.length).toBeGreaterThan(15);
  for (const entry of pages) {
    const url = fillParams(entry.route, NIL);
    const response = await page.goto(url);
    const isPortal = url.startsWith("/portal");
    if (isPortal) expect(response?.status(), url).toBe(404);
    else expect([200, 404], url).toContain(response?.status());
    // Portal pages are a plain 404. Admin pages without a session end at /login or at a 404, with no Release B heading.
    if (!isPortal && response?.status() === 200) expect(new URL(page.url()).pathname, url).toBe("/login");
    await expect(page.getByRole("heading", { level: 1, name: /Advertiser portal|Quotes|Bookings|Settlements|Inventory|Organizations|Delivery|Incidents|Creatives/i }), url).toHaveCount(0);
  }
});

test("portal and admin Release B responses are never cached and the portal is out of robots and the sitemap", async ({ request }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /portal");
  expect(robots).toContain("Disallow: /admin");
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const needle of ["/portal", "/admin", "/api/"]) expect(sitemap, needle).not.toContain(needle);
  for (const url of [`/api/v1/portal/bookings/${NIL}`, "/api/v1/admin/bookings", `/api/v1/admin/settlements/${NIL}`]) {
    const response = await request.get(url);
    expect(response.headers()["cache-control"], url).toContain("no-store");
  }
});
