import { describe, expect, it } from "vitest";
import { buildAuthConfig, SESSION_EXPIRES_IN_SECONDS } from "./config";

const base = {
  APP_ENV: "development" as const,
  APP_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "s".repeat(32),
  BETTER_AUTH_URL: undefined,
  GOOGLE_CLIENT_ID: undefined,
  GOOGLE_CLIENT_SECRET: undefined,
};

describe("buildAuthConfig", () => {
  it("requires a secret", () => {
    expect(() => buildAuthConfig({ ...base, BETTER_AUTH_SECRET: undefined })).toThrow("BETTER_AUTH_SECRET");
  });
  it("uses exact origins from configuration only", () => {
    const config = buildAuthConfig({ ...base, BETTER_AUTH_URL: "http://localhost:3000/some/path" });
    expect(config.trustedOrigins).toEqual(["http://localhost:3000"]);
    expect(config.trustedOrigins.some((o) => o.includes("*"))).toBe(false);
  });
  it("includes both origins when they differ", () => {
    const config = buildAuthConfig({ ...base, APP_URL: "https://keryx.example", BETTER_AUTH_URL: "https://auth.keryx.example" });
    expect(config.trustedOrigins).toEqual(["https://auth.keryx.example", "https://keryx.example"]);
  });
  it("requires https in production and secure cookies", () => {
    expect(() => buildAuthConfig({ ...base, APP_ENV: "production" })).toThrow("https");
    const config = buildAuthConfig({ ...base, APP_ENV: "production", APP_URL: "https://keryx.example" });
    expect(config.secureCookies).toBe(true);
  });
  it("uses secure cookies for an https base URL outside production", () => {
    expect(buildAuthConfig({ ...base, APP_ENV: "preview", APP_URL: "https://preview.keryx.example" }).secureCookies).toBe(true);
    expect(buildAuthConfig({ ...base, APP_URL: "http://localhost:3000", BETTER_AUTH_URL: "https://auth.keryx.example" }).secureCookies).toBe(true);
  });
  it("does not use secure cookies for a local http base URL", () => {
    expect(buildAuthConfig(base).secureCookies).toBe(false);
    expect(buildAuthConfig({ ...base, APP_ENV: "test" }).secureCookies).toBe(false);
  });
  it("enables Google only when both credentials exist", () => {
    expect(buildAuthConfig({ ...base, GOOGLE_CLIENT_ID: "id" }).google).toBeNull();
    expect(buildAuthConfig({ ...base, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }).google).toEqual({ clientId: "id", clientSecret: "secret" });
  });
  it("sets a 7 day session", () => {
    expect(SESSION_EXPIRES_IN_SECONDS).toBe(604800);
  });
});
