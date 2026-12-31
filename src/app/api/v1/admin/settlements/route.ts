import { jsonOk, readJson } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { createSettlement, listSettlementsAdmin } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return settlementsAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const query = Object.fromEntries([...new URL(request.url).searchParams.entries()].filter(([, v]) => v !== ""));
    return jsonOk({ items: await listSettlementsAdmin(db, staff, query) }, requestId);
  });
}

/** Creates revision 1 as a DRAFT. A blocked calculation creates nothing and returns the blockers (created: false). Optional Idempotency-Key. */
export function POST(request: Request): Promise<Response> {
  return settlementsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const result = await createSettlement(db, staff, body.value, { idempotencyKey: request.headers.get("idempotency-key")?.trim(), requestId });
    const response = jsonOk(result.data, requestId, result.data.created ? 201 : 200);
    if (result.replayed) response.headers.set("Idempotent-Replay", "true");
    return response;
  });
}
