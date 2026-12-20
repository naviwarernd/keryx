import { expect, test } from "@playwright/test";

// Flags off, no database (the default app on port 3100): the Release B2 portal does not exist.
test("/portal and /portal/accept are plain 404 pages with the flag off", async ({ page }) => {
  for (const route of ["/portal", "/portal/accept"]) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(404);
    await expect(page.getByText(/Advertiser portal|Accept your invitation/)).toHaveCount(0);
  }
});

test("portal and organization APIs return 404 with no side effects when the flag is off", async ({ request }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const accept = await request.post("/api/v1/portal/invitations/accept", { data: { token: "x".repeat(43) }, headers: origin });
  expect(accept.status()).toBe(404);
  expect(accept.headers()["cache-control"]).toContain("no-store");
  expect((await request.get("/api/v1/admin/organizations")).status()).toBe(404);
  expect((await request.post("/api/v1/admin/organizations", { data: { displayName: "X" }, headers: origin })).status()).toBe(404);
});

test("robots disallows /portal and the sitemap does not list it", async ({ request }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /portal");
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).not.toContain("/portal");
});
