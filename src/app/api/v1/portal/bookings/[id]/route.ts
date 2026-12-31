import { jsonOk } from "@/modules/admin/http";
import { organizationOfBooking, portalMemberRoute } from "@/modules/creatives/http";
import { PORTAL_BOOKING_READ_LIMIT } from "@/modules/portal/http";
import { getPortalBooking } from "@/modules/portal/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** One own campaign. A foreign or missing id is the same 404. */
export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return portalMemberRoute(request, { mutating: false, rateLimit: PORTAL_BOOKING_READ_LIMIT, organizationOf: (db) => organizationOfBooking(db, id) }, async ({ member, db, requestId }) =>
    jsonOk(await getPortalBooking(db, { userId: member.userId, organizationId: member.organizationId }, id), requestId),
  );
}
