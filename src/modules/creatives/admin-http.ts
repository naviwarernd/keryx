import "server-only";
import { adminRoute, jsonError, newRequestId, type AdminRouteContext } from "@/modules/admin/http";
import { flagOff } from "@/modules/organizations/http";

/** Staff Route Handler for the creatives API: flag first (404 before any session or data read), then the standard adminRoute guard chain. */
export async function creativesAdminRoute(request: Request, options: { mutating: boolean; rateLimit?: "export" }, run: (ctx: AdminRouteContext) => Promise<Response>): Promise<Response> {
  if (flagOff()) return jsonError(404, "NOT_FOUND", "Not found.", newRequestId());
  return adminRoute(request, options, run);
}
