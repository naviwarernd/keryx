import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { accraToday, exclusiveToLastDay, lastDayToExclusive } from "./dates";
import { evaluateCommitmentGate, isEligible } from "./eligibility";
import { increasesAvailability, planCapacity, reservationConflicts, sameWindow, unitKind } from "./plan";
import * as repo from "./repo";
import { expiringQuerySchema, setCapacitySchema, updateUnitSchema, zodFields } from "./schema";
import type { CapacityResult, ExpiringApproval, GateResult, UnitDto, UnitRecord } from "./types";

type Ctx = Pick<StaffContext, "userId">;
export type InventoryDeps = { now?: Date };

const STALE = "This record changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);

function toDto(u: UnitRecord): UnitDto {
  return { ...u, kind: unitKind(u.unitKey) ?? "PAID", activeLastDay: u.activeTo ? exclusiveToLastDay(u.activeTo) : null };
}

/** The same trigger the service mirrors: a refusal raised by the database becomes the typed conflict. */
function isReservationTriggerError(error: unknown): boolean {
  const e = error as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  const code = e?.code ?? e?.cause?.code;
  const message = `${e?.message ?? ""} ${e?.cause?.message ?? ""}`;
  return code === "23000" && message.includes("active reservations");
}
const conflict = () => new AdminError("RESERVATION_CONFLICT", "An active reservation overlaps this change. Release or move it first.");

async function gate(executor: DbExecutor, placementId: string, now: Date): Promise<GateResult> {
  const input = await repo.loadGateInput(executor, placementId, now);
  if (!input) return { eligible: false, missing: [{ code: "placement", message: "The placement was not found" }] };
  const missing = evaluateCommitmentGate(input);
  return { eligible: missing.length === 0, missing };
}

async function requireEligible(executor: DbExecutor, placementId: string, now: Date): Promise<void> {
  const result = await gate(executor, placementId, now);
  if (!result.eligible) {
    throw new AdminError("INVENTORY_BLOCKED", "This placement is not eligible for inventory. Fix the listed items first.", Object.fromEntries(result.missing.map((m) => [m.code, m.message])));
  }
}

/**
 * Fail closed. True only when the placement exists, its site and placement are published and READY, and
 * every required approval is verified and unexpired (or recorded as not required with a reason). Expired,
 * revoked, paused, archived, missing or unknown validity all return false. Internal: no staff context,
 * for the reservation and quote services that follow.
 */
export async function isPlacementEligibleForCommitments(db: DbExecutor, placementId: string, now: Date = new Date()): Promise<boolean> {
  if (!isUuid(placementId)) return false;
  const input = await repo.loadGateInput(db, placementId, now);
  return input ? isEligible(input) : false;
}

/** Verified approvals that expire within the next `days` days (soonest first). */
export async function approvalsExpiringWithin(db: DbExecutor, days: number, now: Date = new Date()): Promise<ExpiringApproval[]> {
  const parsed = expiringQuerySchema.safeParse({ days });
  if (!parsed.success) throw invalid({ days: "Use a whole number of days from 1 to 365" });
  return repo.expiringApprovals(db, now, parsed.data.days);
}

export async function listExpiringApprovals(db: Database, ctx: Ctx, days: number, deps: InventoryDeps = {}) {
  await assertActiveAdmin(db, ctx);
  return approvalsExpiringWithin(db, days, deps.now ?? new Date());
}

export async function listInventory(db: Database, ctx: Ctx) {
  await assertActiveAdmin(db, ctx);
  return repo.listPlacementOverview(db);
}

export async function getCapacity(db: Database, ctx: Ctx, placementId: string, deps: InventoryDeps = {}) {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(placementId)) throw new AdminError("NOT_FOUND", "Placement not found.");
  const row = await repo.findPlacement(db, placementId);
  if (!row) throw new AdminError("NOT_FOUND", "Placement not found.");
  const now = deps.now ?? new Date();
  const [units, eligibility] = await Promise.all([repo.listUnits(db, placementId), gate(db, placementId, now)]);
  return {
    placement: { id: row.id, siteId: row.siteId, slug: row.publicSlug, title: row.publicTitle, format: row.format, state: row.state, capacity: row.capacity, version: row.version },
    units: units.map(toDto),
    eligibility,
  };
}

/**
 * Converts an eligible placement into its unit set. WALL: exactly WALL-1. SCREEN: `paidCount` sellable
 * PAID units and `hostCount` never sellable HOST units. Repeating the same request changes nothing. Increases
 * need the commitment gate; reductions are refused while an active reservation would be affected.
 */
export async function setCapacity(db: Database, ctx: Ctx, placementId: string, input: unknown, requestId?: string, deps: InventoryDeps = {}): Promise<CapacityResult> {
  const parsed = setCapacitySchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(placementId)) throw new AdminError("NOT_FOUND", "Placement not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  try {
    return await db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const p = await repo.lockPlacement(tx, placementId);
      if (!p) throw new AdminError("NOT_FOUND", "Placement not found.");
      if (p.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);

      const fields: Record<string, string> = {};
      if (d.activeFrom === undefined) fields.activeFrom = "Enter the first active day, or choose open ended";
      if (d.activeLastDay === undefined) fields.activeLastDay = "Enter the last active day, or choose open ended";
      if (p.format === "WALL") {
        if (d.paidCount !== undefined) fields.paidCount = "A wall has exactly one unit";
        if (d.hostCount !== undefined) fields.hostCount = "A wall has no host units";
      } else {
        if (d.paidCount === undefined) fields.paidCount = "Enter the approved number of paid units";
        if (d.hostCount === undefined) fields.hostCount = "Enter the number of host reserved units (0 if none)";
      }
      if (Object.keys(fields).length) throw invalid(fields);
      const window = { from: d.activeFrom ?? null, to: d.activeLastDay ? lastDayToExclusive(d.activeLastDay) : null };

      const existing = await repo.listUnits(tx, placementId, true);
      const plan = planCapacity({ format: p.format, existing, paid: d.paidCount ?? 0, host: d.hostCount ?? 0, window });
      if (plan.create.length === 0 && plan.changes.length === 0) {
        return { changed: false, placementId, units: existing.map(toDto), created: [], reactivated: [], retired: [], windowUpdated: [] };
      }

      if (plan.increases) await requireEligible(tx, placementId, now);

      const reservations = await repo.activeReservations(tx, plan.changes.map((c) => c.unit.id), accraToday(now));
      const blocked = plan.changes
        .map((c) => ({ key: c.unit.unitKey, n: reservationConflicts(c.after, reservations.get(c.unit.id) ?? []).length }))
        .filter((c) => c.n > 0);
      if (blocked.length) {
        throw new AdminError("RESERVATION_CONFLICT", "Active reservations overlap this change. Release or move them first.", Object.fromEntries(blocked.map((b) => [b.key, `${b.n} active reservation${b.n === 1 ? "" : "s"}`])));
      }

      for (const c of plan.changes) {
        if (!(await repo.updateUnitRow(tx, c.unit, c.patch))) throw new AdminError("VERSION_CONFLICT", STALE);
      }
      await repo.insertUnits(tx, plan.create.map((u) => ({ placementId, unitKey: u.unitKey, sellable: u.sellable, activeFrom: window.from, activeTo: window.to })));

      await repo.bumpPlacementVersion(tx, placementId);

      await recordAuditEvent(tx, {
        actorType: "USER",
        actorId: ctx.userId,
        entityType: "placement",
        entityId: placementId,
        action: "INVENTORY_CAPACITY_SET",
        metadata: {
          format: p.format,
          paidCount: d.paidCount ?? 0,
          hostCount: d.hostCount ?? 0,
          created: plan.create.length,
          reactivated: plan.reactivate.length,
          retired: plan.retire.length,
          windowUpdated: plan.windowUpdated.length,
          ...(window.from ? { activeFrom: window.from } : {}),
          ...(window.to ? { activeTo: window.to } : {}),
        },
        requestId,
      });
      const units = await repo.listUnits(tx, placementId);
      return {
        changed: true,
        placementId,
        units: units.map(toDto),
        created: plan.create.map((u) => u.unitKey),
        reactivated: plan.reactivate,
        retired: plan.retire,
        windowUpdated: plan.windowUpdated,
      };
    });
  } catch (error) {
    if (isReservationTriggerError(error)) throw conflict();
    throw error;
  }
}

/** Changes one unit: operational state, sellable flag or planned window. Host units are never sellable. */
export async function updateUnit(db: Database, ctx: Ctx, unitId: string, input: unknown, requestId?: string, deps: InventoryDeps = {}): Promise<UnitDto> {
  const parsed = updateUnitSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(unitId)) throw new AdminError("NOT_FOUND", "Unit not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  try {
    return await db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const [probe] = await repo.unitPlacement(tx, unitId);
      if (!probe) throw new AdminError("NOT_FOUND", "Unit not found.");
      // Same lock order as setCapacity: placement first, then the unit row.
      await repo.lockPlacement(tx, probe.placementId);
      const unit = await repo.findUnitForUpdate(tx, unitId);
      if (!unit) throw new AdminError("NOT_FOUND", "Unit not found.");
      if (unit.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);

      const isHost = unitKind(unit.unitKey) === "HOST";
      if (isHost && d.sellable === true) throw invalid({ sellable: "Host units are never sellable" });
      const after: UnitRecord = {
        ...unit,
        ...(d.operationalState !== undefined ? { operationalState: d.operationalState } : {}),
        ...(d.sellable !== undefined ? { sellable: d.sellable } : {}),
        ...(d.activeFrom !== undefined ? { activeFrom: d.activeFrom } : {}),
        ...(d.activeLastDay !== undefined ? { activeTo: d.activeLastDay ? lastDayToExclusive(d.activeLastDay) : null } : {}),
      };
      if (after.activeFrom && after.activeTo && after.activeTo <= after.activeFrom) throw invalid({ activeLastDay: "The last active day cannot be before the first active day" });
      const patch = {
        ...(after.operationalState !== unit.operationalState ? { operationalState: after.operationalState } : {}),
        ...(after.sellable !== unit.sellable ? { sellable: after.sellable } : {}),
        ...(!sameWindow({ from: unit.activeFrom, to: unit.activeTo }, { from: after.activeFrom, to: after.activeTo }) ? { activeFrom: after.activeFrom, activeTo: after.activeTo } : {}),
      };
      if (Object.keys(patch).length === 0) return toDto(unit);

      if (increasesAvailability(unit, after)) await requireEligible(tx, unit.placementId, now);
      const reservations = await repo.activeReservations(tx, [unit.id], accraToday(now));
      const clash = reservationConflicts(after, reservations.get(unit.id) ?? []);
      if (clash.length) {
        throw new AdminError("RESERVATION_CONFLICT", "Active reservations overlap this change. Release or move them first.", { [unit.unitKey]: `${clash.length} active reservation${clash.length === 1 ? "" : "s"}` });
      }
      const updated = await repo.updateUnitRow(tx, unit, patch);
      if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
      await recordAuditEvent(tx, {
        actorType: "USER",
        actorId: ctx.userId,
        entityType: "inventory_unit",
        entityId: unit.id,
        action: "INVENTORY_UNIT_UPDATED",
        metadata: { placementId: unit.placementId, unitKey: unit.unitKey, fields: Object.keys(patch).sort().join(","), operationalState: updated.operationalState, sellable: updated.sellable, version: updated.version },
        requestId,
      });
      return toDto(updated);
    });
  } catch (error) {
    if (isReservationTriggerError(error)) throw conflict();
    throw error;
  }
}
