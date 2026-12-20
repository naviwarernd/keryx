import { jsonOk, readJson } from "@/modules/admin/http";
import { inventoryAdminRoute } from "@/modules/inventory/http";
import { setCapacity } from "@/modules/inventory/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** The set capacity command: explicit counts and dates, `expectedVersion` is the placement version. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return inventoryAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await setCapacity(db, staff, id, body.value, requestId), requestId);
  });
}
