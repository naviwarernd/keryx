import { jsonOk } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { getBookingDelivery } from "@/modules/delivery/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return creativesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getBookingDelivery(db, staff, id), requestId));
}
