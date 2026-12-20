import { jsonOk, readJson } from "@/modules/admin/http";
import { acceptInvitation } from "@/modules/organizations/service";
import { PORTAL_ACCEPT_LIMIT, portalSessionRoute } from "@/modules/organizations/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The token travels in the POST body only (never the query string). See docs/adr/0007. */
export function POST(request: Request): Promise<Response> {
  return portalSessionRoute(request, { rateLimit: PORTAL_ACCEPT_LIMIT }, async ({ userId, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const accepted = await acceptInvitation(db, { userId }, body.value, requestId);
    return jsonOk({ organizationId: accepted.organizationId, role: accepted.role }, requestId);
  });
}
