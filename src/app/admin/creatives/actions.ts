"use server";

import { notFound, redirect } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { overrideScan, purgeExpiredAssets, reviewCreative } from "@/modules/creatives/service";
import { isUuid } from "@/modules/leads/query";

// Server actions call the same services as the Route Handlers. The portal flag is checked first (404, nothing read) and each service
// re-verifies the staff row. Failures become allowlisted codes in the query string; reasons and references are never put in the URL.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};

const whole = (raw: string): number => (/^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN);

function failureQuery(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    return `error=${error.code}`;
  }
  throw error;
}

function idOf(data: FormData): string {
  const id = text(data, "versionId");
  if (!isUuid(id)) notFound();
  return id;
}

const back = (query: string): never => redirect(`/admin/creatives?${query}`);

export async function approveCreativeAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let query = "notice=approved";
  try {
    await reviewCreative(getDb(), staff, id, { decision: "APPROVE", expectedVersion: whole(text(data, "expectedVersion")), regulatoryClearanceRef: text(data, "regulatoryClearanceRef") });
  } catch (error) {
    query = failureQuery(error);
  }
  back(query);
}

export async function rejectCreativeAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let query = "notice=rejected";
  try {
    await reviewCreative(getDb(), staff, id, { decision: "REJECT", expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") });
  } catch (error) {
    query = failureQuery(error);
  }
  back(query);
}

export async function overrideScanAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let query = "notice=released";
  try {
    await overrideScan(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") });
  } catch (error) {
    query = failureQuery(error);
  }
  back(query);
}

export async function purgeAction(): Promise<void> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  let query: string;
  try {
    const result = await purgeExpiredAssets(getDb(), staff, {});
    query = `notice=purged&purged=${result.purged}&more=${result.more ? "1" : "0"}`;
  } catch (error) {
    query = failureQuery(error);
  }
  back(query);
}
