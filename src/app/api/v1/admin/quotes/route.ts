import { jsonOk, readJson } from "@/modules/admin/http";
import { quotesAdminRoute } from "@/modules/quotes/http";
import { createQuote, listQuotes } from "@/modules/quotes/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return quotesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const query = Object.fromEntries([...new URL(request.url).searchParams.entries()].filter(([, v]) => v !== ""));
    return jsonOk({ items: await listQuotes(db, staff, query) }, requestId);
  });
}

export function POST(request: Request): Promise<Response> {
  return quotesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await createQuote(db, staff, body.value, requestId), requestId, 201);
  });
}
