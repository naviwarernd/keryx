import { jsonOk } from "@/modules/admin/http";
import { billingAdminRoute } from "@/modules/billing/http";
import { listBookings } from "@/modules/bookings/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return billingAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const query = Object.fromEntries([...new URL(request.url).searchParams.entries()].filter(([, v]) => v !== ""));
    return jsonOk({ items: await listBookings(db, staff, query) }, requestId);
  });
}
