import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { readEvidenceFile } from "@/modules/delivery/evidence";
import { evidenceFileResponse } from "@/modules/delivery/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return creativesAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => evidenceFileResponse(await readEvidenceFile(db, staff, id, { requestId }), requestId));
}
