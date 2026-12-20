import { adminRoute, validationError } from "@/modules/admin/http";
import { exportCsv } from "@/modules/leads/admin-service";
import { parseFilters } from "@/modules/leads/query";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: false, rateLimit: "export" }, async ({ staff, db, requestId }) => {
    const parsed = parseFilters(new URL(request.url).searchParams);
    if (!parsed.ok) return validationError(parsed.fields, requestId);
    const { csv } = await exportCsv(db, staff, parsed.data, requestId);
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="keryx-leads.csv"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": requestId,
      },
    });
  });
}
