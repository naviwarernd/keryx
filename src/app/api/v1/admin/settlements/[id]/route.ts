import { jsonOk, readJson } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { getSettlement, recomputeSettlement } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getSettlement(db, staff, id), requestId));
}

/** The recompute command for a DRAFT (expectedVersion required). Approved and paid statements are frozen. */
export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await recomputeSettlement(db, staff, id, body.value, requestId), requestId);
  });
}
