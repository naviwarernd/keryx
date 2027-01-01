import { and, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { fileAsset } from "@/db/schema";
import { logEvent } from "@/lib/logger";
import { jsonError, newRequestId } from "@/modules/admin/http";
import { getCreativeRuntime } from "@/modules/creatives/runtime";
import type { MemoryMediaStore } from "@/modules/creatives/storage";
import { MAX_CREATIVE_IMAGE_BYTES } from "@/modules/creatives/types";
import { EVIDENCE_TOKEN_SCOPE } from "@/modules/delivery/evidence";
import { isUuid } from "@/modules/leads/query";
import { flagOff } from "@/modules/organizations/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * TEST ADAPTER ONLY, like the portal creative upload route. Stands in for the direct upload of an evidence photo when CREATIVE_STORAGE_MODE=test
 * (APP_ENV development or test). Authorization is the scoped upload token for exactly this asset and key; with any other mode, or the flag off, 404.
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
  const store = rt?.store as Partial<MemoryMediaStore> | undefined;
  if (!rt || !store || typeof store.clientUpload !== "function") return jsonError(404, "NOT_FOUND", "Not found.", requestId);
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const key = new URL(request.url).searchParams.get("key");
  const [asset] = isUuid(id) ? await getDb().select({ id: fileAsset.id }).from(fileAsset).where(and(eq(fileAsset.id, id), eq(fileAsset.category, "EVIDENCE"), eq(fileAsset.status, "UPLOADING"))).limit(1) : [];
  if (!token || !key || !asset) return jsonError(401, "UNAUTHENTICATED", "A valid upload token is required.", requestId);
  if (Number(request.headers.get("content-length") ?? "0") > MAX_CREATIVE_IMAGE_BYTES) return jsonError(413, "PAYLOAD_TOO_LARGE", "The file is too large.", requestId);
  const bytes = new Uint8Array(await request.arrayBuffer());
  const result = (rt.store as MemoryMediaStore).clientUpload({ token, assetId: id, organizationId: EVIDENCE_TOKEN_SCOPE, storageKey: key, bytes, now: new Date() });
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
