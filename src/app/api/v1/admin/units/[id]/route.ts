import { jsonOk, readJson } from "@/modules/admin/http";
import { inventoryAdminRoute } from "@/modules/inventory/http";
import { updateUnit } from "@/modules/inventory/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return inventoryAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await updateUnit(db, staff, id, body.value, requestId), requestId);
  });
}
