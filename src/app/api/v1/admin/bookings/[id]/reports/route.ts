import { jsonOk, readJson } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { createReportDraft } from "@/modules/delivery/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Builds a DRAFT report revision from recorded facts. Publishing is a separate, explicit step. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return creativesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await createReportDraft(db, staff, id, body.value, { requestId }), requestId, 201);
  });
}
