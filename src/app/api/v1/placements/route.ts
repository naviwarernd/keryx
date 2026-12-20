import { z } from "zod";
import { listPublicCatalog } from "@/lib/catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const first = (v: string | null) => (v === null || v.trim() === "" ? undefined : v.trim());
const querySchema = z.object({
  format: z.enum(["WALL", "SCREEN"]).optional(),
  area: z.string().max(80).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(48).optional(),
});

/** Public, flag-gated, eligibility checked on every read. Never cached. */
export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const parsed = querySchema.safeParse({ format: first(params.get("format")), area: first(params.get("area")), cursor: first(params.get("cursor")), limit: first(params.get("limit")) });
  const headers = { "Cache-Control": "no-store" };
  if (!parsed.success) return Response.json({ error: { code: "VALIDATION_ERROR", message: "Invalid filter" } }, { status: 422, headers });
  return Response.json({ data: await listPublicCatalog(parsed.data) }, { headers });
}
