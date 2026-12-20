import { jsonOk, readJson } from "@/modules/admin/http";
import { organizationsAdminRoute } from "@/modules/organizations/http";
import { inviteMember } from "@/modules/organizations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Returns the raw token once, for manual delivery. It is never stored, logged or emailed. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return organizationsAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    const issued = await inviteMember(db, staff, id, body.value, requestId);
    return jsonOk({ invitationId: issued.invitationId, token: issued.token, expiresAt: issued.expiresAt.toISOString() }, requestId, 201);
  });
}
