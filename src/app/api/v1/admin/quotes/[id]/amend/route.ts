import { jsonOk, readJson } from "@/modules/admin/http";
import { quotesAdminRoute } from "@/modules/quotes/http";
import { amendQuote } from "@/modules/quotes/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return quotesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await amendQuote(db, staff, id, body.value, requestId), requestId);
  });
}
