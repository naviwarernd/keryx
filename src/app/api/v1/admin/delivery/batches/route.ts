import { jsonOk } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { listImportBatches } from "@/modules/delivery/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return creativesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await listImportBatches(db, staff, Object.fromEntries(new URL(request.url).searchParams)), requestId));
}
