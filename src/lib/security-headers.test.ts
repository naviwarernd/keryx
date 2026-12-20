import { describe, expect, it } from "vitest";
import { buildCsp, buildHeaderRules, NO_STORE_SOURCES } from "./security-headers";

const global = (appEnv: string | undefined, development = false) =>
  Object.fromEntries(buildHeaderRules({ appEnv, development })[0]!.headers.map((h) => [h.key, h.value]));

describe("security headers", () => {
  it("builds a strict production CSP", () => {
    const csp = buildCsp({ appEnv: "production" });
    for (const part of [
      "default-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "frame-src https://challenges.cloudflare.com",
      "form-action 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "upgrade-insecure-requests",
    ]) expect(csp).toContain(part);
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).not.toContain("ws:");
  });

  it("limits upgrade-insecure-requests to production and relaxes only development", () => {
    expect(buildCsp({ appEnv: "preview" })).not.toContain("upgrade-insecure-requests");
    const dev = buildCsp({ appEnv: "development", development: true });
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws:");
  });

  it("sets the fixed headers everywhere", () => {
    const h = global("production");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Cross-Origin-Opener-Policy"]).toBe("same-origin");
    for (const feature of ["camera", "microphone", "geolocation", "payment", "usb"]) expect(h["Permissions-Policy"]).toContain(`${feature}=()`);
  });

  it("sends HSTS only in production, without includeSubDomains or preload", () => {
    expect(global("production")["Strict-Transport-Security"]).toBe("max-age=31536000");
    for (const env of ["preview", "development", "test", undefined]) expect(global(env)["Strict-Transport-Security"]).toBeUndefined();
  });

  it("sends noindex everywhere except production", () => {
    expect(global("production")["X-Robots-Tag"]).toBeUndefined();
    expect(global("preview")["X-Robots-Tag"]).toBe("noindex, nofollow");
    expect(global(undefined)["X-Robots-Tag"]).toBe("noindex, nofollow");
  });

  it("marks private and session routes no-store", () => {
    const rules = buildHeaderRules({ appEnv: "production" });
    for (const source of ["/admin", "/admin/:path*", "/login", "/api/v1/admin/:path*", "/api/auth/:path*"]) {
      expect(NO_STORE_SOURCES).toContain(source);
      expect(rules.find((r) => r.source === source)?.headers).toEqual([{ key: "Cache-Control", value: "private, no-store" }]);
    }
  });

  it("keeps the portal private, unindexed and referrer-free on the accept page", () => {
    const rules = buildHeaderRules({ appEnv: "production" });
    for (const source of ["/portal", "/portal/:path*", "/api/v1/portal/:path*"]) {
      expect(rules.find((r) => r.source === source)?.headers).toEqual([{ key: "Cache-Control", value: "private, no-store" }]);
    }
    expect(rules.find((r) => r.source === "/portal/:path*" && r.headers[0]?.key === "X-Robots-Tag")?.headers).toEqual([{ key: "X-Robots-Tag", value: "noindex, nofollow" }]);
    expect(rules.find((r) => r.source === "/portal/accept")?.headers).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
  });
});
