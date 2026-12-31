import { jsonOk, readJson } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { createMapping, listMappings } from "@/modules/delivery/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return creativesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await listMappings(db, staff), requestId));
}

export async function POST(request: Request): Promise<Response> {
  return creativesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await createMapping(db, staff, body.value, { requestId }), requestId, 201);
  });
}
