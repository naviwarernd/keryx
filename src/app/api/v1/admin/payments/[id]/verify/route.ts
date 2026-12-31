import { jsonOk, readJson } from "@/modules/admin/http";
import { billingAdminRoute } from "@/modules/billing/http";
import { verifyPayment } from "@/modules/billing/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return billingAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await verifyPayment(db, staff, id, body.value, requestId), requestId, 200);
  });
}
