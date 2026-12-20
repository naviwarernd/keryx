import { expect, test } from "@playwright/test";
import { expectNoCspViolations, watchCsp } from "./csp";

// Flags-off production build served with APP_ENV=preview (see playwright.config.ts).
test("every page carries the fixed security headers and the CSP", async ({ request }) => {
  for (const path of ["/", "/request-quote", "/login", "/robots.txt", "/does-not-exist"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["content-security-policy"], path).toContain("default-src 'self'");
    expect(headers["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(headers["content-security-policy"], path).toContain("object-src 'none'");
    expect(headers["content-security-policy"], path).toContain("frame-src https://challenges.cloudflare.com");
    expect(headers["content-security-policy"], path).not.toContain("upgrade-insecure-requests");
    expect(headers["x-content-type-options"], path).toBe("nosniff");
    expect(headers["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
    expect(headers["x-frame-options"], path).toBe("DENY");
    expect(headers["cross-origin-opener-policy"], path).toBe("same-origin");
    expect(headers["permissions-policy"], path).toContain("camera=()");
    // Not production: no HSTS, and noindex is present.
    expect(headers["strict-transport-security"], path).toBeUndefined();
    expect(headers["x-robots-tag"], path).toContain("noindex");
    expect(headers["x-powered-by"], path).toBeUndefined();
  }
});

test("private and session routes are no-store", async ({ request }) => {
  for (const path of ["/login", "/admin", "/admin/leads", "/api/v1/admin/leads", "/api/auth/get-session"]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.headers()["cache-control"], path).toBe("private, no-store");
  }
});

test("public pages load with zero CSP violations", async ({ page }) => {
  const collected = await watchCsp(page);
  for (const path of ["/", "/about", "/advertise", "/partners", "/contact", "/request-quote", "/locations", "/privacy", "/terms", "/login", "/does-not-exist"]) {
    await expectNoCspViolations(page, path, collected);
  }
});
