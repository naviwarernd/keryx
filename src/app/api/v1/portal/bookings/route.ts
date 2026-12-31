import { jsonOk } from "@/modules/admin/http";
import { portalMemberRoute } from "@/modules/creatives/http";
import { organizationSelector, PORTAL_BOOKING_READ_LIMIT } from "@/modules/portal/http";
import { listPortalBookings, listPortalOrganizations } from "@/modules/portal/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The caller's campaigns for ONE organization chosen on the server from their own memberships. With several memberships and no
 * `?organization=` choice the response carries only the chooser (selectionRequired) and no booking data.
 */
export async function GET(request: Request): Promise<Response> {
  const selector = organizationSelector(request);
  return portalMemberRoute(request, { mutating: false, rateLimit: PORTAL_BOOKING_READ_LIMIT, organizationOf: selector.organizationOf }, async ({ member, db, requestId }) => {
    const organizations = await listPortalOrganizations(db, member.userId);
    if (selector.selectionRequired()) return jsonOk({ organizations, selectedOrganizationId: null, selectionRequired: true, bookings: [] }, requestId);
    const bookings = await listPortalBookings(db, { userId: member.userId, organizationId: member.organizationId });
    return jsonOk({ organizations, selectedOrganizationId: member.organizationId, selectionRequired: false, bookings }, requestId);
  });
}
