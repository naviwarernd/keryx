import { jsonOk } from "@/modules/admin/http";
import { organizationOfBooking, portalMemberRoute } from "@/modules/creatives/http";
import { listPublishedReports } from "@/modules/delivery/report";
import { PORTAL_BOOKING_READ_LIMIT } from "@/modules/portal/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** PUBLISHED reports of one own campaign. Drafts never appear; a foreign or missing booking is the same 404. Viewers may read. */
export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return portalMemberRoute(request, { mutating: false, rateLimit: PORTAL_BOOKING_READ_LIMIT, organizationOf: (db) => organizationOfBooking(db, id) }, async ({ member, db, requestId }) =>
    jsonOk(await listPublishedReports(db, { userId: member.userId, organizationId: member.organizationId }, id), requestId),
  );
}
