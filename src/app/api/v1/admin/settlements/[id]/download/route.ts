import { jsonError } from "@/modules/admin/http";
import { renderStatementCsv, renderStatementHtml, statementFilename } from "@/modules/settlements/render";
import { statementDownloadResponse, settlementsAdminRoute } from "@/modules/settlements/http";
import { downloadFormatSchema } from "@/modules/settlements/schema";
import { prepareDownload } from "@/modules/settlements/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/** Staff only. `?format=html|csv` (html by default). Always an attachment, private no-store, nosniff. */
export async function GET(request: Request, { params }: Params): Promise<Response> {
  const { id } = await params;
  return settlementsAdminRoute(request, { mutating: false, rateLimit: "export" }, async ({ staff, db, requestId }) => {
    const format = downloadFormatSchema.safeParse(new URL(request.url).searchParams.get("format") ?? "html");
    if (!format.success) return jsonError(422, "VALIDATION_ERROR", "Review the fields", requestId, { format: "Use html or csv" });
    const detail = await prepareDownload(db, staff, id, format.data, requestId);
    return statementDownloadResponse(
      format.data === "csv"
        ? { body: renderStatementCsv(detail), contentType: "text/csv; charset=utf-8", filename: statementFilename(detail, "csv") }
        : { body: renderStatementHtml(detail), contentType: "text/html; charset=utf-8", filename: statementFilename(detail, "html") },
      requestId,
    );
  });
}
