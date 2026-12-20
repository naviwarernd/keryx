import { jsonOk, readJson } from "@/modules/admin/http";
import { organizationsAdminRoute } from "@/modules/organizations/http";
import { revokeMembership } from "@/modules/organizations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; userId: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id, userId } = await params;
  return organizationsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await revokeMembership(db, staff, id, userId, body.value, requestId), requestId);
  });
}
