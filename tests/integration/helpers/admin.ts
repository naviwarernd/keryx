import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { closeDb } from "../../../src/db/client";
import { session, staff, user } from "../../../src/db/schema";
import { createTestSessionCookie, createTestUser } from "../../../src/modules/identity/testing";
import { requestHeaders } from "./request-context";
import type { TestDatabase } from "./database";

export const SECRET = randomBytes(32).toString("hex");
export const ORIGIN = "http://localhost:3000";
const env = { APP_ENV: "test", NODE_ENV: "test" };

/** Points the app's lazy getDb/getEnv/getAuth at the test database. Call before any handler runs. */
export function configureAppEnv(database: TestDatabase): void {
  Object.assign(process.env, {
    APP_ENV: "test",
    APP_URL: ORIGIN,
    NEXT_PUBLIC_SITE_URL: ORIGIN,
    DATABASE_URL: database.url,
    BETTER_AUTH_SECRET: SECRET,
    GOOGLE_CLIENT_ID: "id",
    GOOGLE_CLIENT_SECRET: "secret",
  });
}

export async function closeAppDb(): Promise<void> {
  await closeDb();
}

export type TestStaff = { id: string; cookie: string };

export async function makeStaff(
  database: TestDatabase,
  opts: { verified?: boolean; active?: boolean; asStaff?: boolean } = {},
): Promise<TestStaff> {
  const db = database.db as never;
  const u = await createTestUser(db, { email: `u${randomBytes(4).toString("hex")}@example.test`, emailVerified: opts.verified ?? true }, env);
  if (opts.asStaff !== false) await database.db.insert(staff).values({ userId: u.id, role: "ADMIN", active: opts.active ?? true });
  const cookie = await createTestSessionCookie(db, { userId: u.id, secret: SECRET }, env);
  return { id: u.id, cookie };
}

export async function deactivate(database: TestDatabase, id: string): Promise<void> {
  await database.db.update(staff).set({ active: false }).where(eq(staff.userId, id));
}
export async function dropSessions(database: TestDatabase, id: string): Promise<void> {
  await database.db.delete(session).where(eq(session.userId, id));
}
export async function unverify(database: TestDatabase, id: string): Promise<void> {
  await database.db.update(user).set({ emailVerified: false }).where(eq(user.id, id));
}

export type CallOptions = { cookie?: string; origin?: string | null; body?: unknown; rawBody?: string; headers?: Record<string, string> };

/** Invokes a Route Handler function the way Next would, with cookie, origin and JSON body. */
export async function call(
  handler: (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>,
  method: string,
  url: string,
  options: CallOptions = {},
  id = "",
): Promise<Response> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  for (const [k, v] of Object.entries(options.headers ?? {})) headers.set(k, v);
  if (options.origin !== null && method !== "GET") headers.set("origin", options.origin ?? ORIGIN);
  const raw = options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined);
  if (raw !== undefined) headers.set("content-type", "application/json");
  requestHeaders.current = headers;
  return handler(new Request(`${ORIGIN}${url}`, { method, headers, body: raw }), { params: Promise.resolve({ id }) });
}

/** Like `call`, for routes with several dynamic segments (for example [id] and [invId]). */
export async function callRoute(
  handler: (request: Request, ctx: { params: Promise<never> }) => Promise<Response>,
  method: string,
  url: string,
  options: CallOptions = {},
  params: Record<string, string> = {},
): Promise<Response> {
  const headers = new Headers();
  if (options.cookie) headers.set("cookie", options.cookie);
  for (const [k, v] of Object.entries(options.headers ?? {})) headers.set(k, v);
  if (options.origin !== null && method !== "GET") headers.set("origin", options.origin ?? ORIGIN);
  const raw = options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined);
  if (raw !== undefined) headers.set("content-type", "application/json");
  requestHeaders.current = headers;
  return handler(new Request(`${ORIGIN}${url}`, { method, headers, body: raw }), { params: Promise.resolve(params) as Promise<never> });
}
