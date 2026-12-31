"use server";

import { notFound, redirect } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { reviewEvidence } from "@/modules/delivery/evidence";
import { createReportDraft, publishReport } from "@/modules/delivery/report";
import { createMapping, deactivateMapping } from "@/modules/delivery/service";
import { isUuid } from "@/modules/leads/query";

// Server actions call the same services as the Route Handlers. The portal flag is checked first (404, nothing read) and each service
// re-verifies the ADMIN row. Failures become allowlisted codes in the query string; reasons, references and log content are never put in the URL.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const whole = (raw: string): number => (/^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN);
const optionalWhole = (raw: string): number | null => (raw === "" ? null : whole(raw));

function failureQuery(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const fields = error.code === "VALIDATION_ERROR" ? Object.keys(error.fields ?? {}).filter((k) => /^[A-Za-z0-9.]{1,40}$/.test(k)).slice(0, 8) : [];
    return `derror=${error.code}${fields.length ? `&dfields=${fields.join(",")}` : ""}`;
  }
  throw error;
}

function idOf(data: FormData, key: string): string {
  const id = text(data, key);
  if (!isUuid(id)) notFound();
  return id;
}

// ---------------------------------------------------------------- mappings (/admin/delivery)

async function mappingRun(notice: string, command: (staff: Awaited<ReturnType<typeof requirePageStaff>>) => Promise<unknown>): Promise<never> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  let query = `dnotice=${notice}`;
  try {
    await command(staff);
  } catch (error) {
    query = failureQuery(error);
  }
  return redirect(`/admin/delivery?${query}`);
}

export async function createDeviceMappingAction(data: FormData): Promise<void> {
  return mappingRun("device-mapped", (staff) => createMapping(getDb(), staff, { kind: "DEVICE", sourceSystem: text(data, "sourceSystem"), deviceRef: text(data, "deviceRef"), placementId: text(data, "placementId") }));
}

export async function createCreativeMappingAction(data: FormData): Promise<void> {
  return mappingRun("creative-mapped", (staff) => createMapping(getDb(), staff, { kind: "CREATIVE", sourceSystem: text(data, "sourceSystem"), vendorCreativeId: text(data, "vendorCreativeId"), creativeVersionId: text(data, "creativeVersionId") }));
}

export async function deactivateMappingAction(data: FormData): Promise<void> {
  const kind = text(data, "kind") === "CREATIVE" ? "CREATIVE" : "DEVICE";
  return mappingRun("mapping-deactivated", (staff) => deactivateMapping(getDb(), staff, idOf(data, "mappingId"), { kind }));
}

// ---------------------------------------------------------------- booking delivery section (/admin/bookings/[id])

async function bookingRun(data: FormData, notice: string, command: (staff: Awaited<ReturnType<typeof requirePageStaff>>) => Promise<unknown>): Promise<never> {
  requirePortalFlag();
  const bookingId = idOf(data, "bookingId");
  const staff = await requirePageStaff();
  let query = `dnotice=${notice}`;
  try {
    await command(staff);
  } catch (error) {
    query = failureQuery(error);
  }
  return redirect(`/admin/bookings/${bookingId}?${query}#delivery-heading`);
}

export async function reviewEvidenceAction(data: FormData): Promise<void> {
  const accept = text(data, "decision") === "ACCEPT";
  const expectedVersion = whole(text(data, "expectedVersion"));
  return bookingRun(data, accept ? "evidence-accepted" : "evidence-rejected", (staff) =>
    reviewEvidence(getDb(), staff, idOf(data, "evidenceId"), accept ? { decision: "ACCEPT", expectedVersion } : { decision: "REJECT", expectedVersion, reason: text(data, "reason") }),
  );
}

export async function createReportDraftAction(data: FormData): Promise<void> {
  const windowFields = [text(data, "winStartDate"), text(data, "winEndDate"), text(data, "winStartTime"), text(data, "winEndTime")];
  const hasWindow = windowFields.some(Boolean);
  const aggregate = [text(data, "aggPlays"), text(data, "aggMethod"), text(data, "aggCoverage")];
  return bookingRun(data, "draft-created", (staff) =>
    createReportDraft(getDb(), staff, idOf(data, "bookingId"), {
      periodStart: text(data, "periodStart"),
      periodEnd: text(data, "periodEnd"),
      loopSeconds: optionalWhole(text(data, "loopSeconds")),
      operatingWindows: hasWindow ? [{ startDate: windowFields[0], endDate: windowFields[1], startTime: windowFields[2], endTime: windowFields[3] }] : [],
      vendorAggregate: aggregate.some(Boolean) ? { plays: whole(aggregate[0]!), method: aggregate[1], coverageNote: aggregate[2] } : null,
    }),
  );
}

export async function publishReportAction(data: FormData): Promise<void> {
  return bookingRun(data, "report-published", (staff) => publishReport(getDb(), staff, idOf(data, "reportId"), { expectedVersion: whole(text(data, "expectedVersion")) }));
}
