import { jsonOk, readJson } from "@/modules/admin/http";
import { organizationsAdminRoute } from "@/modules/organizations/http";
import { createOrganization, listOrganizations } from "@/modules/organizations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return organizationsAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk({ items: await listOrganizations(db, staff) }, requestId));
}

export function POST(request: Request): Promise<Response> {
  return organizationsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const created = await createOrganization(db, staff, body.value, requestId);
    return jsonOk({ id: created.id, version: created.version }, requestId, 201);
  });
}
