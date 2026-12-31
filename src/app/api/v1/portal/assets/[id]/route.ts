import { assetResponse, organizationOfAsset, portalMemberRoute, PORTAL_CREATIVE_READ_LIMIT } from "@/modules/creatives/http";
import { readOwnAsset } from "@/modules/creatives/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Secure same-origin stream of a VERIFIED creative to members of the owning organization. Anything else is a JSON 404 with no bytes. */
export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return portalMemberRoute(request, { mutating: false, rateLimit: PORTAL_CREATIVE_READ_LIMIT, organizationOf: (db) => organizationOfAsset(db, id) }, async ({ member, db, requestId }) => {
    const served = await readOwnAsset(db, { userId: member.userId, organizationId: member.organizationId }, id, { requestId });
    return assetResponse(served, requestId, new URL(request.url).searchParams.get("inline") === "1");
  });
}
