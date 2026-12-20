import { OUTBOX_STATES } from "@/db/schema";
import { adminRoute, jsonOk, validationError } from "@/modules/admin/http";
import { decodeCursor } from "@/modules/leads/query";
import { listOutbox, type OutboxState } from "@/modules/notifications/admin-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return adminRoute(request, { mutating: false }, async ({ staff, db, requestId }) => {
    const p = new URL(request.url).searchParams;
    const fields: Record<string, string> = {};
    const state = p.get("state") || undefined;
    if (state && !(OUTBOX_STATES as readonly string[]).includes(state)) fields.state = "Invalid value";
    const cursorRaw = p.get("cursor") || undefined;
    const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
    if (cursorRaw && !cursor) fields.cursor = "Invalid cursor";
    const limitRaw = p.get("limit");
    if (limitRaw !== null && limitRaw !== "" && !/^\d{1,6}$/.test(limitRaw)) fields.limit = "Invalid value";
    if (Object.keys(fields).length > 0) return validationError(fields, requestId);
    const limit = limitRaw ? Number(limitRaw) : undefined;
    return jsonOk(await listOutbox(db, staff, { state: state as OutboxState | undefined, cursor, limit }), requestId);
  });
}
