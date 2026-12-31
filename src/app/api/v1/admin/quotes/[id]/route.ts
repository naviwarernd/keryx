import { jsonOk, readJson } from "@/modules/admin/http";
import { quotesAdminRoute } from "@/modules/quotes/http";
import { closeQuote, getQuote, updateQuote } from "@/modules/quotes/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return quotesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getQuote(db, staff, id), requestId));
}

/** A body with `status` closes the quote (DECLINED or WITHDRAWN, with a reason). Otherwise it edits a draft. */
export async function PATCH(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return quotesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const closing = typeof body.value === "object" && body.value !== null && "status" in body.value;
    return jsonOk(closing ? await closeQuote(db, staff, id, body.value, requestId) : await updateQuote(db, staff, id, body.value, requestId), requestId);
  });
}
