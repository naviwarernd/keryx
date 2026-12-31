import { getCreativeRuntime } from "@/modules/creatives/runtime";
import type { MemoryMediaStore } from "@/modules/creatives/storage";
import { flagOff } from "@/modules/organizations/http";
import { logEvent } from "@/lib/logger";
import { jsonError, newRequestId } from "@/modules/admin/http";
import { MAX_CREATIVE_IMAGE_BYTES } from "@/modules/creatives/types";
import { getDb } from "@/db/client";
import { organizationOfAsset } from "@/modules/creatives/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * TEST ADAPTER ONLY. Stands in for the browser's direct upload to the private store when CREATIVE_STORAGE_MODE=test (APP_ENV development or test).
 * Authorization is the scoped upload token (Authorization: Bearer), exactly as with the real store: no session is used. With any other
 * mode, or with the portal flag off, this route does not exist (404).
 */
async function handle(request: Request, { params }: Params, requestId: string): Promise<Response> {
  const { id } = await params;
  if (flagOff()) return jsonError(404, "NOT_FOUND", "Not found.", requestId);
  let rt;
  try {
    rt = getCreativeRuntime();
  } catch {
    rt = null;
  }
  // Duck-typed on purpose: the store is a process singleton shared by separately bundled routes and pages, so `instanceof` can fail across bundles.
  const store = rt?.store as Partial<MemoryMediaStore> | undefined;
  if (!rt || !store || typeof store.clientUpload !== "function") return jsonError(404, "NOT_FOUND", "Not found.", requestId);
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const key = new URL(request.url).searchParams.get("key");
  const organizationId = await organizationOfAsset(getDb(), id);
  if (!token || !key || !organizationId) return jsonError(401, "UNAUTHENTICATED", "A valid upload token is required.", requestId);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_CREATIVE_IMAGE_BYTES) return jsonError(413, "PAYLOAD_TOO_LARGE", "The file is too large.", requestId);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const result = (rt.store as MemoryMediaStore).clientUpload({ token, assetId: id, organizationId, storageKey: key, bytes, now: new Date() });
  if (!result.ok && result.reason === "ALREADY_UPLOADED") return jsonError(409, "CONFLICT", "This upload target was already written.", requestId);
  if (!result.ok) return jsonError(result.reason === "TOO_LARGE" ? 413 : 401, result.reason === "TOO_LARGE" ? "PAYLOAD_TOO_LARGE" : "UNAUTHENTICATED", "The upload token was not accepted.", requestId);
  return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } });
}

/** Any failure (for example a database error) is a generic 500 envelope and a log line with the error name only; nothing else leaves the process. */
export async function PUT(request: Request, context: Params): Promise<Response> {
  const requestId = newRequestId();
  try {
    return await handle(request, context, requestId);
  } catch (error) {
    logEvent("error", "test upload failed", { requestId, event: "upload.test_adapter_failed", errorName: error instanceof Error ? error.name : "unknown" });
    return jsonError(500, "INTERNAL_ERROR", "Something went wrong. Please try again.", requestId);
  }
}
