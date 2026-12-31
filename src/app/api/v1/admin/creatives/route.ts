import { jsonOk } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { listCreatives } from "@/modules/creatives/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return creativesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const q = Object.fromEntries(new URL(request.url).searchParams);
    return jsonOk({ items: await listCreatives(db, staff, q) }, requestId);
  });
}
