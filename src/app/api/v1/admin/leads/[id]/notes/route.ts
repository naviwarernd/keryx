import { adminRoute, jsonOk, readJson } from "@/modules/admin/http";
import { addNote } from "@/modules/leads/admin-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await addNote(db, staff, id, body.value, requestId), requestId, 201);
  });
}
