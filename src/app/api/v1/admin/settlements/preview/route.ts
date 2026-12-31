import { jsonOk } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { previewSettlement } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a statement for a site and month would contain, with blockers. Writes nothing. */
export function GET(request: Request): Promise<Response> {
  return settlementsAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const query = Object.fromEntries([...new URL(request.url).searchParams.entries()].filter(([, v]) => v !== ""));
    return jsonOk(await previewSettlement(db, staff, query), requestId);
  });
}
