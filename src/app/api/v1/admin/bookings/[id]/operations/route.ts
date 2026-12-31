import { jsonOk } from "@/modules/admin/http";
import { billingAdminRoute } from "@/modules/billing/http";
import { getBookingOperations } from "@/modules/bookings/operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return billingAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getBookingOperations(db, staff, id), requestId));
}
