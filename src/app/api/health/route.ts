import { getDb } from "@/db/client";
import { getAppEnv } from "@/lib/env";
import { buildHealthPayload, pingDatabase } from "@/lib/health";
import { version } from "../../../../package.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
} as const;

/** Unauthenticated liveness and readiness probe. Minimal body: no secrets, no PII, no error detail. */
export async function GET(): Promise<Response> {
  let appEnv = "unknown";
  try {
    appEnv = getAppEnv();
  } catch {
    // Invalid APP_ENV: report unknown rather than failing the probe.
  }
  const db = await pingDatabase(getDb);
  return Response.json(buildHealthPayload({ version, appEnv, db }), { status: db ? 200 : 503, headers: HEADERS });
}
