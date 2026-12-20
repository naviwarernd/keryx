import { jsonOk } from "@/modules/admin/http";
import { organizationsAdminRoute } from "@/modules/organizations/http";
import { getOrganization } from "@/modules/organizations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return organizationsAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => jsonOk(await getOrganization(db, staff, id), requestId));
}
