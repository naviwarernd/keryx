"use server";

import { notFound, redirect } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { revalidateCatalog } from "@/modules/catalog/revalidate";
import {
  createPlacement,
  createSite,
  publishPlacement,
  unpublishPlacement,
  updatePlacement,
  updateSite,
  upsertReadiness,
} from "@/modules/catalog/service";
import { isUuid } from "@/modules/leads/query";

// Server actions call the same services as the Route Handlers. The service re-verifies the staff row
// and enforces versions, validation and the publish gate. Failures come back as query codes.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const orNull = (v: string): string | null => (v === "" ? null : v);

class FormError extends Error {
  constructor(readonly field: string, message: string) {
    super(message);
  }
}

function intOrNull(data: FormData, key: string): number | null {
  const v = text(data, key);
  if (v === "") return null;
  if (!/^\d{1,9}$/.test(v)) throw new FormError(key, "Enter a whole number");
  return Number(v);
}

function pesewasOrNull(data: FormData, key: string): number | null {
  const v = text(data, key);
  if (v === "") return null;
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) throw new FormError(key, "Enter an amount in cedis, for example 1250.00");
  return Math.round(Number(v) * 100);
}

function numberOrNull(data: FormData, key: string): number | null {
  const v = text(data, key);
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new FormError(key, "Enter a number");
  return n;
}

const versionOf = (data: FormData): number => Number(text(data, "expectedVersion"));

function siteIdOf(data: FormData): string {
  const id = text(data, "siteId");
  if (!isUuid(id)) notFound();
  return id;
}

function go(path: string, query: Record<string, string>): never {
  return redirect(`${path}?${new URLSearchParams(query).toString()}`);
}

/** Maps typed errors to query codes. Messages come from the service or this file, and are shown as text. */
function fail(path: string, error: unknown, anchor = ""): never {
  if (error instanceof FormError) return go(path, { error: "VALIDATION_ERROR", field: error.field, msg: error.message });
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const field = error.fields ? Object.keys(error.fields)[0] : undefined;
    const msg = error.fields && field ? error.fields[field] : undefined;
    return go(path, { error: error.code, ...(field ? { field } : {}), ...(msg ? { msg: msg.slice(0, 200) } : {}), ...(anchor ? { at: anchor } : {}) });
  }
  throw error;
}

async function run(path: string, notice: string, work: () => Promise<unknown>, anchor = ""): Promise<never> {
  try {
    await work();
  } catch (error) {
    fail(path, error, anchor);
  }
  return go(path, { notice, ...(anchor ? { at: anchor } : {}) });
}

function siteBody(data: FormData) {
  return {
    internalName: text(data, "internalName"),
    publicTitle: text(data, "publicTitle"),
    slug: text(data, "slug"),
    typeContext: text(data, "typeContext"),
    area: text(data, "area"),
    city: text(data, "city"),
    privateAddress: orNull(text(data, "privateAddress")),
    privateContact: orNull(text(data, "privateContact")),
    publicAddress: orNull(text(data, "publicAddress")),
    latitude: numberOrNull(data, "latitude"),
    longitude: numberOrNull(data, "longitude"),
    agreementStatus: orNull(text(data, "agreementStatus")),
  };
}

export async function createSiteAction(data: FormData): Promise<void> {
  const staff = await requirePageStaff();
  let id: string;
  try {
    const row = await createSite(getDb(), staff, siteBody(data));
    id = row.id;
  } catch (error) {
    fail("/admin/locations/new", error);
  }
  redirect(`/admin/locations/${id}?notice=site-created`);
}

export async function updateSiteAction(data: FormData): Promise<void> {
  const id = siteIdOf(data);
  const staff = await requirePageStaff();
  await run(`/admin/locations/${id}`, "site-saved", async () => {
    await updateSite(getDb(), staff, id, { expectedVersion: versionOf(data), ...siteBody(data) });
    revalidateCatalog();
  }, "site");
}

function placementBody(data: FormData, format: string) {
  const common = {
    publicTitle: text(data, "publicTitle"),
    publicSummary: orNull(text(data, "publicSummary")),
    photoAssetRef: orNull(text(data, "photoAssetRef")),
    creativeSpecPublic: orNull(text(data, "creativeSpecPublic")),
    pricePesewas: pesewasOrNull(data, "price"),
    pricePublishApproved: data.get("pricePublishApproved") === "on",
  };
  if (format === "WALL") {
    return { ...common, widthMm: intOrNull(data, "widthMm"), heightMm: intOrNull(data, "heightMm"), capacity: 1 };
  }
  const hours = text(data, "operatingHours");
  return {
    ...common,
    resolutionWidthPx: intOrNull(data, "resolutionWidthPx"),
    resolutionHeightPx: intOrNull(data, "resolutionHeightPx"),
    orientation: orNull(text(data, "orientation")),
    operatingHoursSpec: hours ? { summary: hours } : null,
    // Never defaulted: the founder enters the approved screen count.
    capacity: intOrNull(data, "capacity") ?? undefined,
  };
}

export async function createPlacementAction(data: FormData): Promise<void> {
  const siteId = siteIdOf(data);
  const staff = await requirePageStaff();
  const format = text(data, "format");
  await run(`/admin/locations/${siteId}`, "placement-created", async () => {
    const body = placementBody(data, format);
    await createPlacement(getDb(), staff, siteId, { format, publicSlug: text(data, "publicSlug"), ...stripNulls(body) });
  }, "new-placement");
}

/** Create takes absent keys for unset values; update takes explicit nulls so a field can be cleared. */
function stripNulls<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;
}

export async function updatePlacementAction(data: FormData): Promise<void> {
  const siteId = siteIdOf(data);
  const placementId = text(data, "placementId");
  if (!isUuid(placementId)) notFound();
  const staff = await requirePageStaff();
  const format = text(data, "format");
  await run(`/admin/locations/${siteId}`, "placement-saved", async () => {
    await updatePlacement(getDb(), staff, placementId, { expectedVersion: versionOf(data), ...placementBody(data, format) });
    revalidateCatalog();
  }, placementId);
}

export async function readinessAction(data: FormData): Promise<void> {
  const siteId = siteIdOf(data);
  const staff = await requirePageStaff();
  const status = text(data, "status");
  const expiry = text(data, "expiry");
  const version = text(data, "recordVersion");
  await run(`/admin/locations/${siteId}`, "readiness-saved", async () => {
    await upsertReadiness(getDb(), staff, siteId, {
      requirementType: text(data, "requirementType"),
      status,
      ...(status === "VERIFIED" ? (expiry === "none" ? { noExpiry: true } : { validUntil: text(data, "validUntil") }) : {}),
      ...(status === "NOT_REQUIRED" ? { notRequiredReason: text(data, "notRequiredReason") } : {}),
      privateReference: orNull(text(data, "privateReference")),
      privateNotes: orNull(text(data, "privateNotes")),
      ...(version ? { expectedVersion: Number(version) } : {}),
    });
    revalidateCatalog();
  }, "readiness");
}

export async function publishAction(data: FormData): Promise<void> {
  const siteId = siteIdOf(data);
  const placementId = text(data, "placementId");
  if (!isUuid(placementId)) notFound();
  const staff = await requirePageStaff();
  await run(`/admin/locations/${siteId}`, "published", async () => {
    const { placement } = await publishPlacement(getDb(), staff, placementId, { expectedVersion: versionOf(data), reason: text(data, "reason") });
    revalidateCatalog(placement.publicSlug);
  }, placementId);
}

export async function unpublishAction(data: FormData): Promise<void> {
  const siteId = siteIdOf(data);
  const placementId = text(data, "placementId");
  if (!isUuid(placementId)) notFound();
  const staff = await requirePageStaff();
  const action = text(data, "action");
  await run(`/admin/locations/${siteId}`, `unpublish-${action}`, async () => {
    const { placement } = await unpublishPlacement(getDb(), staff, placementId, { expectedVersion: versionOf(data), action, reason: text(data, "reason") });
    revalidateCatalog(placement.publicSlug);
  }, placementId);
}
