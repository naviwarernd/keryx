import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { createAuth } from "../../src/modules/identity/auth";
import { buildAuthConfig, SESSION_EXPIRES_IN_SECONDS } from "../../src/modules/identity/config";
import { createTestSessionCookie, createTestUser } from "../../src/modules/identity/testing";

/**
 * Session and cookie flags for https base URLs, through Better Auth itself (the same createAuth the app uses). The sign-in endpoint sets the
 * OAuth state cookie, which uses the configured cookie attributes exactly like the session cookie does.
 */
let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

const base = { BETTER_AUTH_SECRET: "s".repeat(40), GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret", BETTER_AUTH_URL: undefined };

async function signIn(appUrl: string, appEnv: "production" | "preview" | "development" | "test", origin: string | null, extra: { cookie?: string; callbackURL?: string } = {}) {
  const auth = createAuth(database.db as never, buildAuthConfig({ ...base, APP_ENV: appEnv, APP_URL: appUrl }));
  const headers = new Headers({ "content-type": "application/json" });
  if (origin) headers.set("origin", origin);
  if (extra.cookie) headers.set("cookie", extra.cookie);
  const response = await auth.handler(new Request(`${new URL(appUrl).origin}/api/auth/sign-in/social`, { method: "POST", headers, body: JSON.stringify({ provider: "google", callbackURL: extra.callbackURL ?? "/admin" }) }));
  return { response, cookies: response.headers.getSetCookie() };
}

describe("cookie attributes", () => {
  for (const [label, url, env] of [["production https", "https://keryx.example", "production"], ["preview https", "https://preview.keryx.example", "preview"]] as const) {
    it(`${label}: every cookie set is Secure, HttpOnly and SameSite=Lax, with the __Secure- prefix`, async () => {
      const { response, cookies } = await signIn(url, env, url);
      expect(response.status).toBe(200);
      expect(cookies.length).toBeGreaterThan(0);
      for (const cookie of cookies) {
        expect(cookie, cookie).toMatch(/^__Secure-/);
        expect(cookie, cookie).toMatch(/;\s*Secure/i);
        expect(cookie, cookie).toMatch(/;\s*HttpOnly/i);
        expect(cookie, cookie).toMatch(/;\s*SameSite=Lax/i);
        expect(cookie, cookie).toMatch(/;\s*Path=\//i);
        expect(cookie, cookie).not.toMatch(/;\s*Domain=/i);
      }
    });
  }

  it("a plain http development origin does not set Secure (so local sign-in works) but stays HttpOnly and Lax", async () => {
    const { cookies } = await signIn("http://localhost:3000", "development", "http://localhost:3000");
    expect(cookies.length).toBeGreaterThan(0);
    for (const cookie of cookies) {
      expect(cookie).not.toMatch(/;\s*Secure/i);
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      expect(cookie).toMatch(/;\s*SameSite=Lax/i);
    }
  });

  it("production refuses a non-https base URL", () => {
    expect(() => buildAuthConfig({ ...base, APP_ENV: "production", APP_URL: "http://keryx.example" })).toThrow(/https/);
  });

  it("Better Auth's origin check stays on: a foreign or missing Origin on a request that carries a session cookie is refused and sets no cookie", async () => {
    for (const origin of ["https://evil.example", null]) {
      const { response, cookies } = await signIn("https://keryx.example", "production", origin, { cookie: "__Secure-better-auth.session_token=forged" });
      expect([400, 401, 403], `origin ${origin}`).toContain(response.status);
      expect(cookies).toEqual([]);
    }
  });

  it("a callbackURL that leaves the trusted origins is refused (no open redirect after sign-in)", async () => {
    for (const callbackURL of ["https://evil.example/steal", "//evil.example", "https://keryx.example.evil.example/"]) {
      const { response, cookies } = await signIn("https://keryx.example", "production", "https://keryx.example", { callbackURL });
      expect([400, 403], callbackURL).toContain(response.status);
      expect(cookies, callbackURL).toEqual([]);
    }
  });

  it("session lifetime is bounded: 7 days, and the test helper cookie follows the same name rules", async () => {
    expect(SESSION_EXPIRES_IN_SECONDS).toBe(7 * 24 * 3600);
    const u = await createTestUser(database.db as never, { email: "cookie-user@example.test", emailVerified: true }, { APP_ENV: "test", NODE_ENV: "test" });
    const cookie = await createTestSessionCookie(database.db as never, { userId: u.id, secret: "s".repeat(40) }, { APP_ENV: "test", NODE_ENV: "test" });
    expect(cookie).toMatch(/^better-auth\.session_token=/);
    const row = (await database.pool.query(`SELECT expires_at FROM session WHERE user_id = $1`, [u.id])).rows[0] as { expires_at: Date };
    expect(row.expires_at.getTime() - Date.now()).toBeLessThanOrEqual(SESSION_EXPIRES_IN_SECONDS * 1000 + 5000);
  });

  it("the test session helper refuses to run outside APP_ENV=test (it can never mint a session in production)", async () => {
    await expect(createTestSessionCookie(database.db as never, { userId: "x", secret: "s".repeat(40) }, { APP_ENV: "production", NODE_ENV: "production" })).rejects.toThrow();
    await expect(createTestUser(database.db as never, { email: "x@example.test", emailVerified: true }, { APP_ENV: "preview", NODE_ENV: "production" })).rejects.toThrow();
  });
});
