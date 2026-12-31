import { jsonOk, readJson } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { purgeExpiredAssets } from "@/modules/creatives/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Purge expired or quarantine-failed uploads (bounded, audited). Body is optional: { limit }. */
export async function POST(request: Request): Promise<Response> {
  return creativesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const raw = await request.text();
    let value: unknown = {};
    if (raw.trim() !== "") {
      const body = await readJson(new Request(request.url, { method: "POST", body: raw }), requestId);
      if (!body.ok) return body.response;
      value = body.value;
    }
    return jsonOk(await purgeExpiredAssets(db, staff, value, { requestId }), requestId);
  });
}
