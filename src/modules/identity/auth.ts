import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Database } from "@/db/client";
import { getDb } from "@/db/client";
import * as schema from "@/db/schema";
import { getEnv } from "@/lib/env";
import { buildAuthConfig, SESSION_EXPIRES_IN_SECONDS, SESSION_UPDATE_AGE_SECONDS, type AuthConfig } from "./config";

/**
 * Better Auth with Google as the only provider and database sessions.
 *
 * Sign-up decision: sign-up stays enabled so the owner's first Google sign-in can create the `user`
 * row that the bootstrap script needs. A user row grants nothing: privileges come only from a
 * `staff` row, which only the owner-run bootstrap script (or a later admin workflow) inserts, and
 * every request re-checks it (see access.ts). Google reports email_verified, which becomes
 * user.email_verified. No email/password, no magic link, no other plugins.
 */
export function createAuth(db: Database, config: AuthConfig) {
  return betterAuth({
    secret: config.secret,
    baseURL: config.baseURL,
    trustedOrigins: config.trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: schema.user, session: schema.session, account: schema.account, verification: schema.verification },
    }),
    emailAndPassword: { enabled: false },
    socialProviders: config.google ? { google: config.google } : {},
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      updateAge: SESSION_UPDATE_AGE_SECONDS,
      // Always read the session from the database so revocation applies on the next request.
      cookieCache: { enabled: false },
    },
    advanced: {
      // Explicit false: Better Auth otherwise skips origin checks when NODE_ENV=test. Never skip them here.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      useSecureCookies: config.secureCookies,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: config.secureCookies },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | undefined;

/** Lazy so importing or building needs no secrets. */
export function getAuth(): Auth {
  instance ??= createAuth(getDb(), buildAuthConfig(getEnv()));
  return instance;
}
