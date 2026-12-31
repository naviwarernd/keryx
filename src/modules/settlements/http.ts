import "server-only";
import { adminRoute, jsonError, newRequestId, type AdminRouteContext } from "@/modules/admin/http";
import { flagOff } from "@/modules/organizations/http";
import { MANUAL_NOTICE } from "./render";

/** Staff Route Handler for the settlements API: flag first (404 before any session or data read), then the standard adminRoute guard chain. */
export async function settlementsAdminRoute(
  request: Request,
  options: { mutating: boolean; rateLimit?: "export" },
  run: (ctx: AdminRouteContext) => Promise<Response>,
): Promise<Response> {
  if (flagOff()) return jsonError(404, "NOT_FOUND", "Not found.", newRequestId());
  return adminRoute(request, options, run);
}

/** A generated statement: always an attachment, private no-store, nosniff, sandboxed, fixed server-built filename. */
export function statementDownloadResponse(file: { body: string; contentType: string; filename: string }, requestId: string): Response {
  return new Response(file.body, {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Robots-Tag": "noindex",
      "X-Statement-Notice": MANUAL_NOTICE,
      "X-Request-Id": requestId,
    },
  });
}
