import { adminRoute, jsonOk, readJson } from "@/modules/admin/http";
import { createPlacement } from "@/modules/catalog/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const created = await createPlacement(db, staff, id, body.value, requestId);
    return jsonOk({ id: created.id, version: created.version }, requestId, 201);
  });
}
