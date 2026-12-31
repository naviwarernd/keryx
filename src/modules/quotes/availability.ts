import "server-only";
import type { Database } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import type { StaffContext } from "@/modules/identity/access";
import { isPlacementEligibleForCommitments } from "@/modules/inventory/service";
import { validateRange } from "./dates";
import * as repo from "./repo";
import { availabilityQuerySchema, quoteZodFields } from "./schema";
import type { AvailabilityResult } from "./types";

/**
 * Indicative availability for one placement and a bounded date range (at most MAX_LINE_DAYS days, one placement per call).
 * It is a read for planning a quote. It never reserves anything and it can be stale the moment it returns:
 * the hold transaction is the only arbiter. Counts only; no unit keys, no quote or organization data.
 */
export async function getAvailability(db: Database, ctx: Pick<StaffContext, "userId">, query: unknown, now: Date = new Date()): Promise<AvailabilityResult> {
  const parsed = availabilityQuerySchema.safeParse(query);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw new AdminError("VALIDATION_ERROR", "Review the fields", quoteZodFields(parsed.error));
  const { placementId, startDate, endDate } = parsed.data;
  const range = validateRange(startDate, endDate);
  if (!range.ok) throw new AdminError("VALIDATION_ERROR", "Review the fields", { endDate: range.reason });
  const info = (await repo.placementInfo(db, [placementId])).get(placementId);
  if (!info) throw new AdminError("NOT_FOUND", "Placement not found.");
  const eligible = await isPlacementEligibleForCommitments(db, placementId, now);
  const units = (await repo.availabilityUnits(db, placementId)).filter((u) => (u.activeFrom === null || u.activeFrom <= startDate) && (u.activeTo === null || u.activeTo >= endDate));
  const busy = await repo.overlappingActive(db, units.map((u) => u.id), startDate, endDate, now);
  const held = new Set(busy.filter((b) => b.state === "HELD").map((b) => b.unitId));
  const committed = new Set(busy.filter((b) => b.state === "COMMITTED").map((b) => b.unitId));
  const blocked = new Set([...held, ...committed]);
  return {
    indicative: true,
    placementId,
    format: info.format,
    startDate,
    endDate,
    eligible,
    sellableUnits: units.length,
    availableUnits: eligible ? units.filter((u) => !blocked.has(u.id)).length : 0,
    heldUnits: held.size,
    committedUnits: committed.size,
  };
}
