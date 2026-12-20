import { jsonOk } from "@/modules/admin/http";
import { organizationsAdminRoute } from "@/modules/organizations/http";
import { revokeInvitation } from "@/modules/organizations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; invId: string }> };

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id, invId } = await params;
  return organizationsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => jsonOk(await revokeInvitation(db, staff, id, invId, requestId), requestId));
}
