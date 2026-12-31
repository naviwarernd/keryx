import { jsonOk, readJson } from "@/modules/admin/http";
import { quotesAdminRoute } from "@/modules/quotes/http";
import { expireDueHoldsAction } from "@/modules/reservations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admin action: expire due quotes and holds now. Counts only. An empty body is allowed. */
export async function POST(request: Request): Promise<Response> {
  return quotesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const text = await request.clone().text();
    const body = text.trim() === "" ? { ok: true as const, value: {} } : await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await expireDueHoldsAction(db, staff, body.value, requestId), requestId);
  });
}
