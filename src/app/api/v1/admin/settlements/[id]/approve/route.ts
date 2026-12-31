import { jsonOk, readJson } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { approveSettlement } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Optional Idempotency-Key header: a replay with the same key and body returns the first response. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const result = await approveSettlement(db, staff, id, body.value, { idempotencyKey: request.headers.get("idempotency-key")?.trim(), requestId });
    const response = jsonOk(result.data, requestId);
    if (result.replayed) response.headers.set("Idempotent-Replay", "true");
    return response;
  });
}
