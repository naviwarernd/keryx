import "server-only";
import type { Database } from "@/db/client";
import { incident, placement } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { lockPlacementIncidentsExclusive } from "@/modules/inventory/incident-guard";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import * as repo from "./repo";
import { listIncidentsSchema, openIncidentSchema, resolveIncidentSchema } from "./schema";
import type { IncidentDto } from "./types";

/**
 * Incidents (Release B5). An OPEN incident on a placement blocks new holds, the confirm of a hold, and new SCHEDULED and LIVE transitions of any
 * booking on it, and makes its LIVE bookings read as blocked (a derived flag, never a stored status). Resolving unblocks. Opening and resolving take
 * the exclusive per-placement incident lock (see inventory/incident-guard) so a concurrent hold either sees the incident or finishes first.
 * Audit rows carry ids, flags and counts. The cause and response text never reach the audit trail.
 */

type Ctx = Pick<StaffContext, "userId">;
const STALE = "This incident changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const placementNotFound = () => new AdminError("NOT_FOUND", "Placement not found.");
const incidentNotFound = () => new AdminError("NOT_FOUND", "Incident not found.");

export function toIncidentDto(r: repo.IncidentRow): IncidentDto {
  return {
    id: r.id,
    placementId: r.placementId,
    state: r.state,
    cause: r.cause,
    affectedFrom: r.affectedFrom,
    affectedTo: r.affectedTo,
    response: r.response,
    makegoodDecision: r.makegoodDecision,
    openedAt: r.openedAt,
    resolvedAt: r.resolvedAt,
    version: r.version,
  };
}

export async function openIncident(db: Database, ctx: Ctx, placementId: string, input: unknown, requestId?: string, deps: { now?: Date } = {}): Promise<IncidentDto & { liveBookingsBlocked: number }> {
  const parsed = openIncidentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(placementId)) throw placementNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    await lockPlacementIncidentsExclusive(tx, placementId);
    const [p] = await tx.select({ id: placement.id }).from(placement).where(eq(placement.id, placementId)).limit(1);
    if (!p) throw placementNotFound();
    const [row] = await tx
      .insert(incident)
      .values({ placementId, cause: d.cause, affectedFrom: d.affectedFrom ? new Date(d.affectedFrom) : null, affectedTo: d.affectedTo ? new Date(d.affectedTo) : null, response: d.response?.trim() || null, state: "OPEN", openedAt: now, createdBy: ctx.userId })
      .returning();
    if (!row) throw new Error("incident insert returned no row");
    const live = await repo.liveBookingCount(tx, placementId);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "incident", entityId: row.id, action: "INCIDENT_OPENED", metadata: { placementId, liveBookingsBlocked: live, hasInterval: row.affectedFrom !== null || row.affectedTo !== null }, requestId });
    return { ...toIncidentDto(row), liveBookingsBlocked: live };
  });
}

export async function resolveIncident(db: Database, ctx: Ctx, incidentId: string, input: unknown, requestId?: string, deps: { now?: Date } = {}): Promise<IncidentDto> {
  const parsed = resolveIncidentSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(incidentId)) throw incidentNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const probe = await repo.findIncident(tx, incidentId);
    if (!probe) throw incidentNotFound();
    await lockPlacementIncidentsExclusive(tx, probe.placementId);
    const cur = await repo.lockIncident(tx, incidentId);
    if (!cur) throw incidentNotFound();
    if (cur.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (cur.state !== "OPEN") throw new AdminError("INVALID_TRANSITION", "This incident is already resolved.");
    const decision = d.makegoodDecision ?? null;
    const resolvedAt = now.getTime() < cur.openedAt.getTime() ? cur.openedAt : now;
    const [row] = await tx
      .update(incident)
      .set({ state: "RESOLVED", resolvedAt, resolvedBy: ctx.userId, response: d.response, makegoodDecision: decision, decidedBy: decision ? ctx.userId : null, updatedAt: sql`now()`, version: sql`${incident.version} + 1` })
      .where(and(eq(incident.id, incidentId), eq(incident.version, d.expectedVersion)))
      .returning();
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "incident", entityId: incidentId, action: "INCIDENT_RESOLVED", metadata: { placementId: row.placementId, makegoodDecision: decision ?? "UNDECIDED", version: row.version }, requestId });
    return toIncidentDto(row);
  });
}

export async function listIncidents(db: Database, ctx: Ctx, placementId: string | null, query: unknown = {}): Promise<IncidentDto[]> {
  const parsed = listIncidentsSchema.safeParse(query ?? {});
  await assertActiveAdmin(db, ctx);
  if (placementId !== null && !isUuid(placementId)) throw placementNotFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  return (await repo.listIncidentRows(db, { placementId: placementId ?? undefined, state: parsed.data.state })).map(toIncidentDto);
}
