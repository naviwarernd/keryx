import "server-only";
import { jsonError } from "@/modules/admin/http";
import { BodyTooLargeError, readBodyLimited } from "@/modules/leads/service";
import type { ServedEvidence } from "./evidence";
import type { ReportDownload } from "./report";
import { IMPORT_LIMITS } from "./types";

/** Import bodies carry the whole file inside JSON, so they get their own bound (file bytes plus mapping and coverage). */
export const IMPORT_MAX_BODY_BYTES = IMPORT_LIMITS.maxBytes + 64 * 1024;

export async function readImportJson(request: Request, requestId: string): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  let raw: string;
  try {
    raw = await readBodyLimited(request, IMPORT_MAX_BODY_BYTES);
  } catch (error) {
    return error instanceof BodyTooLargeError
      ? { ok: false, response: jsonError(413, "PAYLOAD_TOO_LARGE", `The request body must be at most ${IMPORT_MAX_BODY_BYTES} bytes.`, requestId) }
      : { ok: false, response: jsonError(400, "MALFORMED_JSON", "The request body could not be read.", requestId) };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, response: jsonError(400, "MALFORMED_JSON", "The request body is not valid JSON.", requestId) };
  }
}

const securityHeaders = (requestId: string): Record<string, string> => ({
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Request-Id": requestId,
});

/** Generated report summary: always an attachment, private no-store, nosniff, fixed server-built filename. */
export function reportDownloadResponse(file: ReportDownload, requestId: string): Response {
  return new Response(file.body, { status: 200, headers: { ...securityHeaders(requestId), "Content-Type": file.contentType, "Content-Disposition": `attachment; filename="${file.filename}"` } });
}

const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png" };

export function evidenceFileResponse(served: ServedEvidence, requestId: string): Response {
  return new Response(Buffer.from(served.bytes), {
    status: 200,
    headers: { ...securityHeaders(requestId), "Content-Type": served.mime, "Content-Length": String(served.bytes.byteLength), "Content-Disposition": `attachment; filename="evidence-${served.assetId}.${EXTENSION[served.mime] ?? "bin"}"` },
  });
}

