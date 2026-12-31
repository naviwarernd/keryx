import { jsonOk, readJson } from "@/modules/admin/http";
import { billingAdminRoute } from "@/modules/billing/http";
import { listIncidents, openIncident } from "@/modules/bookings/incidents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return billingAdminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const state = new URL(request.url).searchParams.get("state");
    return jsonOk(await listIncidents(db, staff, id, state ? { state } : {}), requestId);
  });
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return billingAdminRoute(request, { mutating: true }, async ({ staff, db, requestId }) => {
    const body = await readJson(request, requestId);
    if (!body.ok) return body.response;
    return jsonOk(await openIncident(db, staff, id, body.value, requestId), requestId, 201);
  });
}
