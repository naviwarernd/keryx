import { adminRoute, jsonOk, readJson } from "@/modules/admin/http";
import { revalidateCatalog } from "@/modules/catalog/revalidate";
import { unpublishPlacement } from "@/modules/catalog/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const { placement } = await unpublishPlacement(db, staff, id, body.value, requestId);
    revalidateCatalog(placement.publicSlug);
    return jsonOk({ id: placement.id, state: placement.state, version: placement.version }, requestId);
  });
}
