import type { INVENTORY_OPERATIONAL_STATES } from "@/db/schema/inventory";

export type OperationalState = (typeof INVENTORY_OPERATIONAL_STATES)[number];
export type UnitKind = "WALL" | "PAID" | "HOST";

/** Bounds on explicit founder input. The unit_key column allows at most two digits. */
export const MAX_PAID_UNITS = 32;
export const MAX_HOST_UNITS = 8;

/** Half open window of whole local dates. Null means open on that side. */
export type Window = { from: string | null; to: string | null };

export type UnitRecord = {
  id: string;
  placementId: string;
  unitKey: string;
  sellable: boolean;
  activeFrom: string | null;
  activeTo: string | null;
  operationalState: OperationalState;
  version: number;
};

/** Staff facing unit. `activeLastDay` is the inclusive last day shown in the UI (activeTo - 1). */
export type UnitDto = UnitRecord & { kind: UnitKind; activeLastDay: string | null };

/** A reservation that is still active (HELD or COMMITTED) and not wholly in the past. */
export type ActiveReservation = { unitId: string; startDate: string; endDate: string };

export type GateResult = { eligible: boolean; missing: Array<{ code: string; message: string }> };

export type CapacityResult = {
  changed: boolean;
  placementId: string;
  units: UnitDto[];
  created: string[];
  reactivated: string[];
  retired: string[];
  windowUpdated: string[];
};

export type ExpiringApproval = {
  siteId: string;
  siteTitle: string;
  placementId: string | null;
  requirementType: string;
  validUntil: Date;
  /** Live placements the approval carries. */
  placementIds: string[];
};
