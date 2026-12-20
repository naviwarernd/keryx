import { findPublicPlacementBySlug } from "@/lib/catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;
  const headers = { "Cache-Control": "no-store" };
  const found = await findPublicPlacementBySlug(slug);
  if (!found) return Response.json({ error: { code: "NOT_FOUND", message: "This location is not available." } }, { status: 404, headers });
  return Response.json({ data: found }, { headers });
}
