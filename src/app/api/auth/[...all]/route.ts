import { toNextJsHandler } from "better-auth/next-js";
import { getAuth } from "@/modules/identity/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Better Auth endpoints (Google sign-in, callback, sign-out, session). Origin checks use the configured trusted origins. */
export function GET(request: Request): Promise<Response> {
  return toNextJsHandler(getAuth()).GET(request);
}

export function POST(request: Request): Promise<Response> {
  return toNextJsHandler(getAuth()).POST(request);
}
