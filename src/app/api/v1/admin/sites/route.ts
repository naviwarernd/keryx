import { adminRoute, jsonOk, readJson } from "@/modules/admin/http";
import { createSite, listSites } from "@/modules/catalog/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk({ items: await listSites(db, staff) }, requestId));
}

export function POST(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const created = await createSite(db, staff, body.value, requestId);
    return jsonOk({ id: created.id, version: created.version }, requestId, 201);
  });
}
