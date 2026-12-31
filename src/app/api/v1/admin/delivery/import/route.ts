import { jsonOk } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { readImportJson } from "@/modules/delivery/http";
import { importDeliveryLog } from "@/modules/delivery/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Dry run (writes nothing) or apply (needs the dry run's preview token). Bounded body, flag first, ADMIN only, export-grade rate limit. */
export async function POST(request: Request): Promise<Response> {
  return creativesAdminRoute(request, { mutating: true, rateLimit: "export" }, async ({ staff, db, requestId }) => {
    const body = await readImportJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await importDeliveryLog(db, staff, body.value, { requestId }), requestId);
  });
}
