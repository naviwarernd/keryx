import { jsonOk, readJson } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { createAgreement, listAgreements } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk({ items: await listAgreements(db, staff, id) }, requestId));
}

/** Records a new agreement version from the signed agreement. There is no default share. Versions are append-only. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await createAgreement(db, staff, id, body.value, requestId), requestId, 201);
  });
}
