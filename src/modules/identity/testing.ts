import "server-only";
import { createHmac, randomBytes } from "node:crypto";
import type { Database } from "@/db/client";
import { session, user } from "@/db/schema";
import { SESSION_EXPIRES_IN_SECONDS } from "./config";

/**
 * Test-only helpers to create a user and a signed session cookie without Google. They refuse to run
 * unless APP_ENV is exactly "test" and NODE_ENV is not "production", so they cannot work in a deployed
 * environment. Nothing in app code imports this module.
 */
export function assertTestHelpersAllowed(env: Record<string, string | undefined> = process.env): void {
  if (env.APP_ENV !== "test" || env.NODE_ENV === "production") {
    throw new Error("Test auth helpers are only available with APP_ENV=test and NODE_ENV not production.");
  }
}

export async function createTestUser(
  db: Database,
  input: { email: string; name?: string; emailVerified?: boolean },
  env: Record<string, string | undefined> = process.env,
): Promise<{ id: string }> {
  assertTestHelpersAllowed(env);
  const id = `test_${randomBytes(8).toString("hex")}`;
  await db.insert(user).values({ id, email: input.email.toLowerCase(), name: input.name ?? "Synthetic Test", emailVerified: input.emailVerified ?? true });
  return { id };
}

/** Inserts a session row and returns a Cookie header value Better Auth accepts (token signed with HMAC-SHA256). */
export async function createTestSessionCookie(
  db: Database,
  input: { userId: string; secret: string; expiresAt?: Date; secure?: boolean },
  env: Record<string, string | undefined> = process.env,
): Promise<string> {
  assertTestHelpersAllowed(env);
  const token = randomBytes(24).toString("base64url");
  await db.insert(session).values({
    id: `sess_${randomBytes(8).toString("hex")}`,
    token,
    userId: input.userId,
    expiresAt: input.expiresAt ?? new Date(Date.now() + SESSION_EXPIRES_IN_SECONDS * 1000),
  });
  const signature = createHmac("sha256", input.secret).update(token).digest("base64");
  const name = `${input.secure ? "__Secure-" : ""}better-auth.session_token`;
  return `${name}=${encodeURIComponent(`${token}.${signature}`)}`;
}
