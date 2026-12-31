import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { incident } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";

/**
 * Open incident check next to isPlacementEligibleForCommitments (B5). An OPEN incident on a placement blocks new holds, the confirm of a hold
 * and new SCHEDULED and LIVE transitions for it; resolving it unblocks. It is a separate check, not part of the readiness gate: the gate
 * answers "may this placement be sold at all" from approvals, the incident check answers "is something wrong with it right now".
 *
 * Race safety: writers that commit capacity take a SHARED advisory transaction lock per placement before they count, and opening an incident
 * takes the EXCLUSIVE lock, so a hold cannot slip in between an incident being opened and the hold's check. Advisory locks live in their own
 * space and never wait on row locks, so this adds no lock-order cycle with the unit and placement row locks other modules take.
 */
const lockKey = (placementId: string) => sql`hashtextextended(${`incident:${placementId}`}, 0)`;

export async function lockPlacementIncidentsShared(tx: DbExecutor, placementIds: string[]): Promise<void> {
  for (const id of [...new Set(placementIds)].sort()) await tx.execute(sql`select pg_advisory_xact_lock_shared(${lockKey(id)})`);
}
export async function lockPlacementIncidentsExclusive(tx: DbExecutor, placementId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${lockKey(placementId)})`);
}

/** Number of OPEN incidents on the placements. */
export async function openIncidentCount(executor: DbExecutor, placementIds: string[]): Promise<number> {
  if (placementIds.length === 0) return 0;
  const [row] = await executor
    .select({ n: sql<number>`count(*)::int` })
    .from(incident)
    .where(and(inArray(incident.placementId, [...new Set(placementIds)]), eq(incident.state, "OPEN")));
  return row?.n ?? 0;
}

/** Fails closed with INVENTORY_BLOCKED when any of the placements has an OPEN incident. Call inside the committing transaction. */
export async function assertNoOpenIncident(tx: DbExecutor, placementIds: string[], what: string): Promise<void> {
  await lockPlacementIncidentsShared(tx, placementIds);
  if ((await openIncidentCount(tx, placementIds)) > 0) {
    throw new AdminError("INVENTORY_BLOCKED", `A placement has an open incident. ${what} Resolve the incident first.`);
  }
}
