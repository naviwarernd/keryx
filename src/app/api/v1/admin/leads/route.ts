import { adminRoute, jsonOk, validationError } from "@/modules/admin/http";
import { listLeads } from "@/modules/leads/admin-service";
import { parseLeadListQuery } from "@/modules/leads/query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const parsed = parseLeadListQuery(new URL(request.url).searchParams);
    if (!parsed.ok) return validationError(parsed.fields, requestId);
    const { items, nextCursor } = await listLeads(db, staff, parsed.data);
    return jsonOk({ items, nextCursor }, requestId);
  });
}
