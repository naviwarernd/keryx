"use server";

import { notFound, redirect } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { getDb } from "@/db/client";
import { INVENTORY_OPERATIONAL_STATES } from "@/db/schema/inventory";
import { AdminError } from "@/modules/admin/errors";
import { setCapacity, updateUnit } from "@/modules/inventory/service";
import { isUuid } from "@/modules/leads/query";

// The flag is checked before anything else. Counts and dates are never defaulted: an empty field is sent as
// absent and the service answers with a field error.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};

/** Whole number, or undefined when the field is empty. Anything else becomes NaN and fails validation. */
function count(data: FormData, key: string): number | undefined {
  const raw = text(data, key);
  return raw === "" ? undefined : /^\d{1,3}$/.test(raw) ? Number(raw) : Number.NaN;
}

/** A date, null when "open ended" is ticked, undefined when neither is given. */
function day(data: FormData, key: string): string | null | undefined {
  const raw = text(data, key);
  if (raw) return raw;
  return data.get(`${key}Open`) === "on" ? null : undefined;
}

const FIELD_NAMES = ["activeFrom", "activeLastDay", "paidCount", "hostCount", "sellable", "operationalState"];

function failure(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const fields = error.code === "VALIDATION_ERROR" ? Object.keys(error.fields ?? {}).filter((f) => FIELD_NAMES.includes(f)) : [];
    return `error=${error.code}${fields.length ? `&fields=${fields.join(",")}` : ""}`;
  }
  throw error;
}

export async function setCapacityAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const placementId = text(data, "placementId");
  if (!isUuid(placementId)) notFound();
  const staff = await requirePageStaff();
  let query = "notice=capacity-saved";
  try {
    const result = await setCapacity(getDb(), staff, placementId, {
      expectedVersion: Number(text(data, "expectedVersion")),
      paidCount: count(data, "paidCount"),
      hostCount: count(data, "hostCount"),
      activeFrom: day(data, "activeFrom"),
      activeLastDay: day(data, "activeLastDay"),
    });
    if (!result.changed) query = "notice=capacity-unchanged";
  } catch (error) {
    query = failure(error);
  }
  redirect(`/admin/inventory/${placementId}?${query}`);
}

export async function updateUnitAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const placementId = text(data, "placementId");
  const unitId = text(data, "unitId");
  if (!isUuid(placementId) || !isUuid(unitId)) notFound();
  const staff = await requirePageStaff();
  const state = text(data, "operationalState");
  const sellable = text(data, "sellable");
  let query = "notice=unit-saved";
  try {
    await updateUnit(getDb(), staff, unitId, {
      expectedVersion: Number(text(data, "expectedVersion")),
      ...((INVENTORY_OPERATIONAL_STATES as readonly string[]).includes(state) ? { operationalState: state } : {}),
      ...(sellable === "yes" ? { sellable: true } : sellable === "no" ? { sellable: false } : {}),
    });
  } catch (error) {
    query = failure(error);
  }
  redirect(`/admin/inventory/${placementId}?${query}`);
}
