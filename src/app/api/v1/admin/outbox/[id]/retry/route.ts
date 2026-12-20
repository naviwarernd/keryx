import { adminRoute, jsonOk } from "@/modules/admin/http";
import { retryOutbox } from "@/modules/notifications/admin-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Re-queues only. Nothing is sent from this route. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return adminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => jsonOk(await retryOutbox(db, staff, id, requestId), requestId));
}
