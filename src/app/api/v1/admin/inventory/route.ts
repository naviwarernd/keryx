import { jsonError, jsonOk } from "@/modules/admin/http";
import { getCapacity, listInventory } from "@/modules/inventory/service";
import { inventoryAdminRoute } from "@/modules/inventory/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Without `placementId`: every placement with its unit counts. With it: that placement's units and eligibility. */
export function GET(request: Request): Promise<Response> {
  return inventoryAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const placementId = new URL(request.url).searchParams.get("placementId");
    if (placementId === null) return jsonOk({ items: await listInventory(db, staff) }, requestId);
    if (placementId === "") return jsonError(422, "VALIDATION_ERROR", "placementId must not be empty.", requestId);
    return jsonOk(await getCapacity(db, staff, placementId), requestId);
  });
}
