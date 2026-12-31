import { organizationOfBooking, portalMemberRoute } from "@/modules/creatives/http";
import { downloadPublishedReport } from "@/modules/delivery/report";
import { reportDownloadResponse } from "@/modules/delivery/http";
import { PORTAL_BOOKING_READ_LIMIT } from "@/modules/portal/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; reportId: string }> };

/** Generated, self-contained summary of one published report: ?format=html (printable) or csv. Attachment, private no-store, nosniff. */
export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id, reportId } = await params;
  return portalMemberRoute(request, { mutating: false, rateLimit: PORTAL_BOOKING_READ_LIMIT, organizationOf: (db) => organizationOfBooking(db, id) }, async ({ member, db, requestId }) =>
    reportDownloadResponse(await downloadPublishedReport(db, { userId: member.userId, organizationId: member.organizationId }, id, reportId, new URL(request.url).searchParams.get("format")), requestId),
  );
}
