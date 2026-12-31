import { jsonOk, readJson } from "@/modules/admin/http";
import { billingAdminRoute } from "@/modules/billing/http";
import { reissueInvoice } from "@/modules/billing/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Reissues the invoice of a booking after a VOID (a new invoice from the same accepted quote snapshot). */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return billingAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await reissueInvoice(db, staff, id, body.value, requestId), requestId, 201);
  });
}
