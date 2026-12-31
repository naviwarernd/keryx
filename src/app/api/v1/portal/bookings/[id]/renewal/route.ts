import { jsonOk, readJson } from "@/modules/admin/http";
import { organizationOfBooking, portalMemberRoute } from "@/modules/creatives/http";
import { PORTAL_RENEWAL_LIMIT } from "@/modules/portal/http";
import { requestRenewal } from "@/modules/portal/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Renewal request for an own LIVE or COMPLETED booking: creates a lead linked to the campaign, never a booking or hold. Idempotency-Key required. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return portalMemberRoute(request, { mutating: true, rateLimit: PORTAL_RENEWAL_LIMIT, organizationOf: (db) => organizationOfBooking(db, id) }, async ({ member, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const result = await requestRenewal(db, { userId: member.userId, organizationId: member.organizationId }, id, body.value, { requestId, idempotencyKey: request.headers.get("idempotency-key") });
    const response = jsonOk({ reference: result.reference, received: true }, requestId, 201);
    if (result.replayed) response.headers.set("Idempotent-Replay", "true");
    return response;
  });
}
