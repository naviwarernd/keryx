import { jsonOk, readJson } from "@/modules/admin/http";
import { settlementsAdminRoute } from "@/modules/settlements/http";
import { createRevision } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Creates the next revision (a DRAFT) of an approved or paid statement. History is never edited. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await createRevision(db, staff, id, body.value, requestId), requestId, 201);
  });
}
