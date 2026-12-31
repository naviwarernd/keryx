import { jsonOk, readJson } from "@/modules/admin/http";
import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { recordEvidence } from "@/modules/delivery/evidence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Step 2 of evidence recording: verifies the uploaded photo and creates the PENDING record. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return creativesAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await recordEvidence(db, staff, id, body.value, { requestId }), requestId, 201);
  });
}
