import { expect, test } from "@playwright/test";

// Flags off, no database (the default app on port 3100): the Release B2 portal does not exist.
test("/portal and /portal/accept are plain 404 pages with the flag off", async ({ page }) => {
  for (const route of ["/portal", "/portal/accept"]) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(404);
    await expect(page.getByText(/Advertiser portal|Accept your invitation/)).toHaveCount(0);
  }
});

test("portal booking pages and APIs are 404 with the flag off", async ({ page, request }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const id = "00000000-0000-4000-8000-000000000000";
  for (const route of [`/portal/bookings/${id}`, `/portal/bookings/${id}?tab=creative`, "/portal?organization=x"]) {
    const response = await page.goto(route);
    expect(response?.status(), route).toBe(404);
    await expect(page.getByText(/Advertiser portal|Campaign not found/)).toHaveCount(0);
  }
  for (const [method, route, data] of [
    ["get", "/api/v1/portal/bookings", undefined],
    ["get", `/api/v1/portal/bookings/${id}`, undefined],
    ["post", `/api/v1/portal/bookings/${id}/renewal`, { privacyAcknowledged: true }],
    ["post", `/api/v1/portal/bookings/${id}/creative/upload-token`, {}],
  ] as const) {
    const response = await request[method](route, { data, headers: origin });
    expect(response.status(), route).toBe(404);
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

test("inventory and organization admin pages and APIs are 404 with the flag off, with no side effects", async ({ request, page }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const id = "00000000-0000-4000-8000-000000000000";
  for (const route of ["/admin/inventory", `/admin/inventory/${id}`, "/admin/organizations", `/admin/organizations/${id}`]) {
    const response = await page.goto(route);
    // No session: without the flag these never reach sign-in logic for their own content. Either a plain 404 or the sign-in redirect is acceptable, never page content.
    expect([200, 404], route).toContain(response?.status());
    await expect(page.getByRole("heading", { name: /^(Inventory|Organizations|Inventory capacity)$/ })).toHaveCount(0);
  }
  for (const [method, route, data] of [
    ["get", "/api/v1/admin/inventory", undefined],
    ["get", `/api/v1/admin/inventory?placementId=${id}`, undefined],
    ["post", `/api/v1/admin/placements/${id}/units`, { expectedVersion: 1, activeFrom: null, activeLastDay: null }],
    ["patch", `/api/v1/admin/units/${id}`, { expectedVersion: 1, operationalState: "PAUSED" }],
  ] as const) {
    const response = await request[method](route, { data, headers: origin });
    expect(response.status(), route).toBe(404);
    expect(response.headers()["cache-control"]).toContain("no-store");
  }
});

test("robots disallows /portal and the sitemap does not list it", async ({ request }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /portal");
  const sitemap = await (await request.get("/sitemap.xml")).text();
  expect(sitemap).not.toContain("/portal");
});

test("quote pages, APIs, server routes and the cron route are 404 with the flag off, with no side effects", async ({ request, page }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const id = "00000000-0000-4000-8000-000000000000";
  for (const route of ["/admin/quotes", "/admin/quotes/new", `/admin/quotes/${id}`]) {
    const response = await page.goto(route);
    // No session: either a plain 404 or the sign-in redirect is acceptable, never page content.
    expect([200, 404], route).toContain(response?.status());
    await expect(page.getByRole("heading", { name: /^(Quotes|New quote|Quote)$/ })).toHaveCount(0);
  }
  for (const [method, route, data] of [
    ["get", "/api/v1/admin/quotes", undefined],
    ["post", "/api/v1/admin/quotes", { organizationId: id }],
    ["get", `/api/v1/admin/quotes/${id}`, undefined],
    ["patch", `/api/v1/admin/quotes/${id}`, { expectedVersion: 1, lines: [] }],
    ["post", `/api/v1/admin/quotes/${id}/send`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/quotes/${id}/hold`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/quotes/${id}/release`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/quotes/${id}/confirm`, { expectedVersion: 1 }],
    ["post", "/api/v1/admin/quotes/expire-due", {}],
    ["get", `/api/v1/admin/availability?placementId=${id}&startDate=2099-01-01&endDate=2099-01-02`, undefined],
    ["get", "/api/cron/expire-holds", undefined],
  ] as const) {
    const response = await request[method](route, { data, headers: origin });
    expect(response.status(), route).toBe(404);
  }
});

test("booking, invoice, payment and incident pages and APIs are 404 with the flag off, with no side effects", async ({ request, page }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const id = "00000000-0000-4000-8000-000000000000";
  for (const route of ["/admin/bookings", `/admin/bookings/${id}`, "/admin/incidents"]) {
    const response = await page.goto(route);
    // No session: either a plain 404 or the sign-in redirect is acceptable, never page content.
    expect([200, 404], route).toContain(response?.status());
    await expect(page.getByRole("heading", { name: /^(Bookings|Booking|Incidents)$/ })).toHaveCount(0);
  }
  for (const [method, route, data] of [
    ["get", "/api/v1/admin/bookings", undefined],
    ["get", `/api/v1/admin/bookings/${id}`, undefined],
    ["post", `/api/v1/admin/bookings/${id}/transition`, { target: "SCHEDULED", expectedVersion: 1 }],
    ["post", `/api/v1/admin/bookings/${id}/schedule`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/bookings/${id}/creative-approval`, { expectedVersion: 1, reason: "x" }],
    ["post", `/api/v1/admin/bookings/${id}/report-exception`, { expectedVersion: 1, reason: "x" }],
    ["post", `/api/v1/admin/bookings/${id}/cancel`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/bookings/${id}/invoice`, { reason: "x" }],
    ["get", `/api/v1/admin/bookings/${id}/operations`, undefined],
    ["post", `/api/v1/admin/invoices/${id}/payments`, {}],
    ["post", `/api/v1/admin/invoices/${id}/refunds`, {}],
    ["post", `/api/v1/admin/invoices/${id}/void`, { expectedVersion: 1, reason: "x" }],
    ["post", `/api/v1/admin/payments/${id}/verify`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/payments/${id}/reject`, { expectedVersion: 1, reason: "x" }],
    ["post", `/api/v1/admin/payments/${id}/reverse`, { expectedVersion: 1, reason: "x" }],
    ["get", `/api/v1/admin/placements/${id}/incidents`, undefined],
    ["post", `/api/v1/admin/placements/${id}/incidents`, { cause: "x" }],
    ["post", `/api/v1/admin/incidents/${id}/resolve`, { expectedVersion: 1, response: "x" }],
  ] as const) {
    const response = await request[method](route, { data, headers: origin });
    expect(response.status(), route).toBe(404);
  }
});

test("delivery admin pages and APIs are 404 with the flag off, with no side effects", async ({ request, page }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const id = "00000000-0000-4000-8000-000000000000";
  const response = await page.goto("/admin/delivery");
  // No session: a plain 404 or the sign-in redirect, never the delivery page.
  expect([200, 404]).toContain(response?.status());
  await expect(page.getByRole("heading", { level: 1, name: "Delivery" })).toHaveCount(0);
  for (const [method, route, data] of [
    ["get", "/api/v1/admin/delivery/batches", undefined],
    ["post", "/api/v1/admin/delivery/import", { mode: "dry_run" }],
    ["get", "/api/v1/admin/delivery/mappings", undefined],
    ["get", `/api/v1/admin/bookings/${id}/delivery`, undefined],
    ["post", `/api/v1/admin/bookings/${id}/reports`, {}],
    ["post", `/api/v1/admin/reports/${id}/publish`, { expectedVersion: 1 }],
    ["get", `/api/v1/portal/bookings/${id}/reports`, undefined],
    ["get", `/api/v1/portal/bookings/${id}/reports/${id}/download?format=csv`, undefined],
  ] as const) {
    const result = await request[method](route, { data, headers: origin });
    expect(result.status(), route).toBe(404);
    expect(result.headers()["cache-control"], route).toContain("no-store");
  }
});

test("settlement pages and APIs are 404 with the flag off, with no side effects", async ({ request, page }) => {
  const origin = { origin: "http://127.0.0.1:3100" };
  const id = "00000000-0000-4000-8000-000000000000";
  for (const route of ["/admin/settlements", "/admin/settlements/new", `/admin/settlements/${id}`, `/admin/settlements/agreements/${id}`]) {
    const response = await page.goto(route);
    // No session: a plain 404 or the sign-in redirect, never page content.
    expect([200, 404], route).toContain(response?.status());
    await expect(page.getByRole("heading", { level: 1, name: /^(Settlements|New statement|Host agreements)$/ })).toHaveCount(0);
  }
  for (const [method, route, data] of [
    ["get", "/api/v1/admin/settlements", undefined],
    ["post", "/api/v1/admin/settlements", { siteId: id, period: "2024-03" }],
    ["get", `/api/v1/admin/settlements/preview?siteId=${id}&period=2024-03`, undefined],
    ["get", `/api/v1/admin/settlements/${id}`, undefined],
    ["patch", `/api/v1/admin/settlements/${id}`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/settlements/${id}/approve`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/settlements/${id}/record-payout`, { expectedVersion: 1 }],
    ["post", `/api/v1/admin/settlements/${id}/revision`, { reason: "x" }],
    ["get", `/api/v1/admin/settlements/${id}/download?format=csv`, undefined],
    ["get", `/api/v1/admin/sites/${id}/agreements`, undefined],
    ["post", `/api/v1/admin/sites/${id}/agreements`, { shareBps: 1 }],
    ["post", `/api/v1/admin/leads/${id}/renewal-quote`, {}],
  ] as const) {
    const result = await request[method](route, { data, headers: origin });
    expect(result.status(), route).toBe(404);
    expect(result.headers()["cache-control"], route).toContain("no-store");
  }
});
