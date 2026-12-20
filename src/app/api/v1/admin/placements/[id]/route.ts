import { adminRoute, jsonOk, readJson } from "@/modules/admin/http";
import { revalidateCatalog } from "@/modules/catalog/revalidate";
import { getPlacement, updatePlacement } from "@/modules/catalog/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return adminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getPlacement(db, staff, id), requestId));
}

export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const updated = await updatePlacement(db, staff, id, body.value, requestId);
    if (updated.state === "READY") revalidateCatalog(updated.publicSlug);
    return jsonOk({ id: updated.id, version: updated.version, state: updated.state }, requestId);
  });
}
