import { after } from "next/server";
import { createLead } from "@/modules/leads/service";
import { deliverForLead } from "@/modules/notifications/dispatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public lead intake. Thin handler: all policy lives in the leads service. Only POST exists (no anonymous lead retrieval). */
export async function POST(request: Request): Promise<Response> {
  const result = await createLead(request);
  const leadId = result.leadId;
  if (result.status === 201 && leadId) {
    // After the response is sent. deliverForLead never throws; the guard below keeps that true even if after() setup fails.
    try {
      after(() => deliverForLead(leadId));
    } catch {
      // Delivery is retried by the worker; the lead is already stored.
    }
  }
  return Response.json(result.body, { status: result.status, headers: result.headers });
}
