import { jsonOk } from "@/modules/admin/http";
import { billingAdminRoute } from "@/modules/billing/http";
import { getBookingDetail } from "@/modules/bookings/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return billingAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getBookingDetail(db, staff, id), requestId));
}
