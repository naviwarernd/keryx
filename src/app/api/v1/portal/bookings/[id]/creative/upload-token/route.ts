import { jsonOk, readJson } from "@/modules/admin/http";
import { organizationOfBooking, portalMemberRoute, PORTAL_CREATIVE_WRITE_LIMIT } from "@/modules/creatives/http";
import { requestUploadToken } from "@/modules/creatives/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Scoped, short-lived token for ONE direct upload to the private store. No bytes pass through this Function. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return portalMemberRoute(request, { mutating: true, rateLimit: PORTAL_CREATIVE_WRITE_LIMIT, organizationOf: (db) => organizationOfBooking(db, id) }, async ({ member, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await requestUploadToken(db, { userId: member.userId, organizationId: member.organizationId }, id, body.value, { requestId }), requestId, 201);
  });
}
