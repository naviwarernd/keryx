import { jsonOk } from "@/modules/admin/http";
import { getAvailability } from "@/modules/quotes/availability";
import { quotesAdminRoute } from "@/modules/quotes/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Indicative only: the hold transaction is the sole arbiter. One placement and a bounded date range per call. */
export function GET(request: Request): Promise<Response> {
  return quotesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const query = Object.fromEntries([...new URL(request.url).searchParams.entries()].filter(([, v]) => v !== ""));
    return jsonOk(await getAvailability(db, staff, query), requestId);
  });
}
