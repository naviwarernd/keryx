import { createLead } from "@/modules/leads/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public lead intake. Thin handler: all policy lives in the leads service. Only POST exists (no anonymous lead retrieval). */
export async function POST(request: Request): Promise<Response> {
  const result = await createLead(request);
  return Response.json(result.body, { status: result.status, headers: result.headers });
}
