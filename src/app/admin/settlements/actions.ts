"use server";

import { notFound, redirect } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { isUuid } from "@/modules/leads/query";
import { startRenewalQuote } from "@/modules/renewals/service";
import { approveSettlement, createAgreement, createRevision, createSettlement, recomputeSettlement, recordPayout } from "@/modules/settlements/service";

// Server actions call the same services as the Route Handlers. The portal flag is checked first (404, nothing read) and every service
// re-verifies the ADMIN row. Failures become allowlisted codes in the query string. References, reasons and amounts are never put in the URL.

type Staff = Awaited<ReturnType<typeof requirePageStaff>>;

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};
const whole = (raw: string): number => (/^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN);
const idempotencyKey = (data: FormData): string | null => text(data, "idempotencyKey") || null;

function idOf(data: FormData, key: string): string {
  const id = text(data, key);
  if (!isUuid(id)) notFound();
  return id;
}

function failureQuery(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const fields = error.code === "VALIDATION_ERROR" ? Object.keys(error.fields ?? {}).filter((k) => /^[A-Za-z0-9.]{1,40}$/.test(k)).slice(0, 8) : [];
    return `serror=${error.code}${fields.length ? `&sfields=${fields.join(",")}` : ""}`;
  }
  throw error;
}

async function run(back: (query: string) => string, notice: string, command: (staff: Staff) => Promise<unknown>): Promise<never> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  let query = `snotice=${notice}`;
  try {
    await command(staff);
  } catch (error) {
    query = failureQuery(error);
  }
  return redirect(back(query));
}

export async function createAgreementAction(data: FormData): Promise<void> {
  const siteId = idOf(data, "siteId");
  const effectiveTo = text(data, "effectiveTo");
  return run((q) => `/admin/settlements/agreements/${siteId}?${q}`, "agreement-saved", (staff) =>
    createAgreement(getDb(), staff, siteId, {
      shareBps: /^\d{1,5}$/.test(text(data, "shareBps")) ? Number(text(data, "shareBps")) : Number.NaN,
      effectiveFrom: text(data, "effectiveFrom"),
      effectiveTo: effectiveTo === "" ? null : effectiveTo,
      agreementReference: text(data, "agreementReference"),
      signedOn: text(data, "signedOn"),
      signedConfirmed: data.get("signedConfirmed") === "on",
      allocationMethod: text(data, "allocationMethod"),
    }),
  );
}

export async function createSettlementAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const siteId = idOf(data, "siteId");
  const period = text(data, "period");
  let target: string;
  try {
    const result = await createSettlement(getDb(), staff, { siteId, period }, { idempotencyKey: idempotencyKey(data) });
    const made = result.data.settlement;
    target = made ? `/admin/settlements/${made.id}?snotice=created` : `/admin/settlements/new?siteId=${siteId}&period=${encodeURIComponent(period)}&serror=BLOCKED`;
  } catch (error) {
    target = `/admin/settlements/new?siteId=${siteId}&period=${encodeURIComponent(period)}&${failureQuery(error)}`;
  }
  return redirect(target);
}

const detail = (id: string) => (q: string) => `/admin/settlements/${id}?${q}`;

export async function recomputeSettlementAction(data: FormData): Promise<void> {
  const id = idOf(data, "settlementId");
  return run(detail(id), "recomputed", (staff) => recomputeSettlement(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")) }));
}

export async function approveSettlementAction(data: FormData): Promise<void> {
  const id = idOf(data, "settlementId");
  return run(detail(id), "approved", (staff) =>
    approveSettlement(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")), expectedInputHash: text(data, "expectedInputHash"), acknowledgeReportedPayments: data.get("acknowledgeReportedPayments") === "on" }, { idempotencyKey: idempotencyKey(data) }),
  );
}

export async function recordPayoutAction(data: FormData): Promise<void> {
  const id = idOf(data, "settlementId");
  const partial = text(data, "partialReason");
  return run(detail(id), "paid", (staff) =>
    recordPayout(
      getDb(),
      staff,
      id,
      {
        expectedVersion: whole(text(data, "expectedVersion")),
        method: text(data, "method"),
        externalReference: text(data, "externalReference"),
        paidOn: text(data, "paidOn"),
        amountPesewas: text(data, "amountPesewas"),
        partialReason: partial === "" ? null : partial,
      },
      { idempotencyKey: idempotencyKey(data) },
    ),
  );
}

export async function createRevisionAction(data: FormData): Promise<void> {
  const id = idOf(data, "settlementId");
  requirePortalFlag();
  const staff = await requirePageStaff();
  let target: string;
  try {
    const created = await createRevision(getDb(), staff, id, { reason: text(data, "reason") });
    target = `/admin/settlements/${created.settlement.id}?snotice=revision`;
  } catch (error) {
    target = `/admin/settlements/${id}?${failureQuery(error)}`;
  }
  return redirect(target);
}

export async function startRenewalQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const leadId = idOf(data, "leadId");
  let target: string;
  try {
    const result = await startRenewalQuote(getDb(), staff, leadId);
    target = `/admin/quotes/${result.quoteId}?snotice=${result.created ? "renewal-started" : "renewal-existing"}`;
  } catch (error) {
    target = `/admin/leads/${leadId}?${failureQuery(error)}`;
  }
  return redirect(target);
}
