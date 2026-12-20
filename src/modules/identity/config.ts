import type { Env } from "@/lib/env";

/** Database sessions live 7 days. The expiry slides forward at most once a day while the user is active. */
export const SESSION_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 7;
export const SESSION_UPDATE_AGE_SECONDS = 60 * 60 * 24;

export interface AuthConfig {
  secret: string;
  baseURL: string;
  /** Exact origins only. Derived from configuration, never from the request Host header. */
  trustedOrigins: string[];
  google: { clientId: string; clientSecret: string } | null;
  secureCookies: boolean;
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

type AuthEnv = Pick<Env, "APP_ENV" | "APP_URL" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET">;

/** Builds the Better Auth configuration from validated env. Fails closed and names variables only. */
export function buildAuthConfig(env: AuthEnv): AuthConfig {
  if (!env.BETTER_AUTH_SECRET) throw new AuthConfigError("BETTER_AUTH_SECRET is required for staff sign-in.");
  const baseURL = env.BETTER_AUTH_URL ?? env.APP_URL;
  const origin = new URL(baseURL).origin;
  if (env.APP_ENV === "production" && !origin.startsWith("https://")) {
    throw new AuthConfigError("BETTER_AUTH_URL must be https in production.");
  }
  const trustedOrigins = [...new Set([origin, new URL(env.APP_URL).origin])];
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
      : null;
  return { secret: env.BETTER_AUTH_SECRET, baseURL: origin, trustedOrigins, google, secureCookies: env.APP_ENV === "production" || origin.startsWith("https://") };
}
