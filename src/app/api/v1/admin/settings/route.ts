import { adminRoute, jsonOk, readJson } from "@/modules/admin/http";
import { revalidateCatalog } from "@/modules/catalog/revalidate";
import { getSettings, updateSettings } from "@/modules/catalog/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getSettings(db, staff), requestId));
}

export function PATCH(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const updated = await updateSettings(db, staff, body.value, requestId);
    revalidateCatalog();
    return jsonOk(updated, requestId);
  });
}
