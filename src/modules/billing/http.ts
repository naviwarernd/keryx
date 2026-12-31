import "server-only";
import { adminRoute, jsonError, newRequestId, type AdminRouteContext } from "@/modules/admin/http";
import { flagOff } from "@/modules/organizations/http";

/** Staff Route Handler for the billing and booking admin API: flag first (404 before any session or data read), then the standard adminRoute guard chain. */
export async function billingAdminRoute(
  request: Request,
  options: { mutating: boolean },
  run: (ctx: AdminRouteContext) => Promise<Response>,
): Promise<Response> {
  if (flagOff()) return jsonError(404, "NOT_FOUND", "Not found.", newRequestId());
  return adminRoute(request, options, run);
}
