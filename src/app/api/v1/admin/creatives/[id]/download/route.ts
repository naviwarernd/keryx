import { creativesAdminRoute } from "@/modules/creatives/admin-http";
import { assetResponse } from "@/modules/creatives/http";
import { readAssetForStaff } from "@/modules/creatives/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Staff stream of a VERIFIED creative by creative version id. Same headers and rules as the portal download. */
export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return creativesAdminRoute(request, { mutating: false, rateLimit: "export" }, async ({ staff, db, requestId }) => {
    const served = await readAssetForStaff(db, staff, id, { requestId });
    return assetResponse(served, requestId, new URL(request.url).searchParams.get("inline") === "1");
  });
}
