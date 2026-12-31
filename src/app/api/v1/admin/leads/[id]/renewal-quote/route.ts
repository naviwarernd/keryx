import { jsonOk } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { startRenewalQuote } from "@/modules/renewals/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Starts a new DRAFT quote for a portal renewal lead. No prices are copied, nothing is held, nothing is committed. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const result = await startRenewalQuote(db, staff, id, requestId);
    return jsonOk(result, requestId, result.created ? 201 : 200);
  });
}
