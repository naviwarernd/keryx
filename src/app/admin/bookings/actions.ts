"use server";

import { notFound, redirect } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { recordAdjustment, recordPayment, reissueInvoice, rejectPayment, reversePayment, verifyPayment, voidInvoice } from "@/modules/billing/service";
import { openIncident, resolveIncident } from "@/modules/bookings/incidents";
import { cancelBooking, recordGateRecord, recordSchedule, transitionBooking } from "@/modules/bookings/operations";
import { isUuid } from "@/modules/leads/query";

// Server actions call the same services as the Route Handlers. The portal flag is checked before anything else (404, nothing read),
// and each service re-verifies the staff row in the database. Failures become allowlisted codes in the query string and the page
// renders fixed text for each code. Payment references, notes and reasons are never put in the redirect URL.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};

/** Whole number, or NaN when empty or not a number (so validation fails instead of defaulting). */
const whole = (raw: string): number => (/^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN);

/** datetime-local value (Africa/Accra is UTC+0) to an ISO instant. Empty is "", which fails validation. */
function instant(raw: string): string {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) return `${raw}:00Z`;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw) ? `${raw}Z` : raw;
}

function failureQuery(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const fields = error.code === "VALIDATION_ERROR" ? Object.keys(error.fields ?? {}).filter((k) => /^[A-Za-z0-9.]{1,40}$/.test(k)).slice(0, 8) : [];
    return `error=${error.code}${fields.length ? `&fields=${fields.join(",")}` : ""}`;
  }
  throw error;
}

function bookingIdOf(data: FormData): string {
  const id = text(data, "bookingId");
  if (!isUuid(id)) notFound();
  return id;
}

function idOf(data: FormData, key: string): string {
  const id = text(data, key);
  if (!isUuid(id)) notFound();
  return id;
}

const idempotencyKey = (data: FormData): string | null => text(data, "idempotencyKey") || null;
const done = (id: string, query: string): never => redirect(`/admin/bookings/${id}?${query}`);

/** Runs one command and redirects back to the booking with a notice or a fixed error code. */
async function run(data: FormData, notice: string, command: (staff: Awaited<ReturnType<typeof requirePageStaff>>, bookingId: string) => Promise<unknown>): Promise<never> {
  requirePortalFlag();
  const id = bookingIdOf(data);
  const staff = await requirePageStaff();
  let query = `notice=${notice}`;
  try {
    await command(staff, id);
  } catch (error) {
    query = failureQuery(error);
  }
  return done(id, query);
}

export async function recordPaymentAction(data: FormData): Promise<void> {
  const invoiceId = () => idOf(data, "invoiceId");
  return run(data, "payment-recorded", (staff) =>
    recordPayment(getDb(), staff, invoiceId(), {
      method: text(data, "method"),
      provider: text(data, "provider"),
      reference: text(data, "reference"),
      amountPesewas: text(data, "amountPesewas"),
      currency: text(data, "currency"),
      reportedAt: instant(text(data, "reportedAt")),
    }),
  );
}

export async function verifyPaymentAction(data: FormData): Promise<void> {
  return run(data, "payment-verified", (staff) =>
    verifyPayment(getDb(), staff, idOf(data, "paymentId"), {
      expectedVersion: whole(text(data, "expectedVersion")),
      confirmClearedFunds: data.get("confirmClearedFunds") === "on" ? true : false,
      clearanceRef: text(data, "clearanceRef"),
    }),
  );
}

export async function rejectPaymentAction(data: FormData): Promise<void> {
  return run(data, "payment-rejected", (staff) =>
    rejectPayment(getDb(), staff, idOf(data, "paymentId"), { expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") }),
  );
}

export async function reversePaymentAction(data: FormData): Promise<void> {
  return run(data, "payment-reversed", (staff) =>
    reversePayment(getDb(), staff, idOf(data, "paymentId"), { expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") }),
  );
}

export async function recordAdjustmentAction(data: FormData): Promise<void> {
  const externalRef = text(data, "externalRef");
  return run(data, "adjustment-recorded", (staff) =>
    recordAdjustment(getDb(), staff, idOf(data, "invoiceId"), {
      paymentId: text(data, "paymentId"),
      expectedPaymentVersion: whole(text(data, "expectedPaymentVersion")),
      kind: text(data, "kind"),
      amountPesewas: text(data, "amountPesewas"),
      reason: text(data, "reason"),
      ...(externalRef ? { externalRef } : {}),
    }),
  );
}

export async function voidInvoiceAction(data: FormData): Promise<void> {
  return run(data, "invoice-voided", (staff) =>
    voidInvoice(getDb(), staff, idOf(data, "invoiceId"), { expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") }),
  );
}

export async function reissueInvoiceAction(data: FormData): Promise<void> {
  return run(data, "invoice-reissued", (staff, id) => reissueInvoice(getDb(), staff, id, { reason: text(data, "reason") }));
}

export async function recordScheduleAction(data: FormData): Promise<void> {
  const loop = text(data, "loopDescription");
  return run(data, "schedule-saved", (staff, id) =>
    recordSchedule(
      getDb(),
      staff,
      id,
      {
        expectedVersion: whole(text(data, "expectedVersion")),
        operatingWindow: text(data, "operatingWindow"),
        ...(loop ? { loopDescription: loop } : {}),
        deviceReference: text(data, "deviceReference"),
      },
      { idempotencyKey: idempotencyKey(data) },
    ),
  );
}

export async function creativeRecordAction(data: FormData): Promise<void> {
  return run(data, "creative-recorded", (staff, id) =>
    recordGateRecord(getDb(), staff, id, "CREATIVE_APPROVED", { expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") }, { idempotencyKey: idempotencyKey(data) }),
  );
}

export async function reportExceptionAction(data: FormData): Promise<void> {
  return run(data, "report-exception-recorded", (staff, id) =>
    recordGateRecord(getDb(), staff, id, "REPORT_EVIDENCE", { expectedVersion: whole(text(data, "expectedVersion")), reason: text(data, "reason") }, { idempotencyKey: idempotencyKey(data) }),
  );
}

export async function scheduleBookingAction(data: FormData): Promise<void> {
  return run(data, "scheduled", (staff, id) =>
    transitionBooking(getDb(), staff, id, { target: "SCHEDULED", expectedVersion: whole(text(data, "expectedVersion")) }, { idempotencyKey: idempotencyKey(data) }),
  );
}

export async function activateBookingAction(data: FormData): Promise<void> {
  return run(data, "live", (staff, id) =>
    transitionBooking(
      getDb(),
      staff,
      id,
      { target: "LIVE", expectedVersion: whole(text(data, "expectedVersion")), activatedAt: instant(text(data, "activatedAt")), evidenceNote: text(data, "evidenceNote") },
      { idempotencyKey: idempotencyKey(data) },
    ),
  );
}

export async function completeBookingAction(data: FormData): Promise<void> {
  return run(data, "completed", (staff, id) =>
    transitionBooking(getDb(), staff, id, { target: "COMPLETED", expectedVersion: whole(text(data, "expectedVersion")) }, { idempotencyKey: idempotencyKey(data) }),
  );
}

export async function cancelBookingAction(data: FormData): Promise<void> {
  const amount = text(data, "amountPesewas");
  return run(data, "cancelled", (staff, id) =>
    cancelBooking(
      getDb(),
      staff,
      id,
      {
        expectedVersion: whole(text(data, "expectedVersion")),
        reason: text(data, "reason"),
        financialHandling: text(data, "financialHandling"),
        ...(amount ? { amountPesewas: amount } : {}),
        ...(data.get("retainFundsAcknowledged") === "on" ? { retainFundsAcknowledged: true } : {}),
      },
      { idempotencyKey: idempotencyKey(data) },
    ),
  );
}

function incidentInterval(data: FormData): { affectedFrom?: string; affectedTo?: string } {
  const from = text(data, "affectedFrom");
  const to = text(data, "affectedTo");
  return { ...(from ? { affectedFrom: instant(from) } : {}), ...(to ? { affectedTo: instant(to) } : {}) };
}

/** Opens an incident on a placement of this booking. The page offers only the booking's own placements, and the service checks the placement. */
export async function openIncidentAction(data: FormData): Promise<void> {
  const response = text(data, "response");
  return run(data, "incident-opened", (staff) =>
    openIncident(getDb(), staff, idOf(data, "placementId"), { cause: text(data, "cause"), ...incidentInterval(data), ...(response ? { response } : {}) }),
  );
}

/** Resolves an incident from the incidents page (no booking id) or the booking page. */
export async function resolveIncidentAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const incidentId = idOf(data, "incidentId");
  const rawBooking = text(data, "bookingId");
  const staff = await requirePageStaff();
  const decision = text(data, "makegoodDecision");
  let query = "notice=incident-resolved";
  try {
    await resolveIncident(getDb(), staff, incidentId, {
      expectedVersion: whole(text(data, "expectedVersion")),
      response: text(data, "response"),
      ...(decision ? { makegoodDecision: decision } : {}),
    });
  } catch (error) {
    query = failureQuery(error);
  }
  if (isUuid(rawBooking)) return done(rawBooking, query);
  return redirect(`/admin/incidents?${query}`);
}
