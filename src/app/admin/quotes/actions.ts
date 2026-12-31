"use server";

import { notFound, redirect } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { isUuid } from "@/modules/leads/query";
import { amendQuote, closeQuote, createQuote, linkQuote, sendQuote, updateQuote } from "@/modules/quotes/service";
import { confirmQuote, expireDueHoldsAction, holdQuote, releaseQuoteHold } from "@/modules/reservations/service";

// Server actions call the same services as the Route Handlers. The flag is checked before anything else, and each
// service re-verifies the staff row in the database. Prices are never defaulted: an empty field is sent as typed
// and the service answers with a field error. Failures become allowlisted codes in the query string; the page
// renders fixed text for each code.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
};

/** Whole number, or NaN when empty or not a number (so validation fails instead of defaulting). */
const whole = (raw: string): number => (/^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN);

const MAX_FORM_LINES = 20;

/** Reads the indexed line rows. A row is used when any field other than format and quantity is filled in. */
function readLines(data: FormData): Array<Record<string, unknown>> {
  const lines: Array<Record<string, unknown>> = [];
  for (let i = 0; i < MAX_FORM_LINES; i++) {
    const f = (name: string) => text(data, `line-${i}-${name}`);
    const used = ["placement", "start", "end", "rate", "media", "production", "discount", "tax", "taxLabel", "scope", "rationale"].some((n) => f(n) !== "");
    if (!used) continue;
    lines.push({
      ...(f("placement") ? { placementId: f("placement") } : {}),
      format: f("format"),
      startDate: f("start"),
      endDate: f("end"),
      quantity: whole(f("quantity")),
      unitRatePesewas: f("rate"),
      mediaPesewas: f("media"),
      productionPesewas: f("production"),
      discountPesewas: f("discount"),
      taxPesewas: f("tax"),
      ...(f("taxLabel") ? { taxLabel: f("taxLabel") } : {}),
      ...(f("scope") ? { scopeNote: f("scope") } : {}),
      ...(f("rationale") ? { allocationRationale: f("rationale") } : {}),
    });
  }
  return lines;
}

/** datetime-local value, with or without seconds (Africa/Accra is UTC+0), to an ISO instant. Empty is undefined. */
function instant(raw: string): string | undefined {
  if (raw === "") return undefined;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) return `${raw}:00Z`;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw) ? `${raw}Z` : "invalid";
}

function holdHours(data: FormData): { holdDurationHours?: number } {
  const raw = text(data, "holdDurationHours");
  return raw === "" ? {} : { holdDurationHours: whole(raw) };
}

function failureQuery(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const fields = error.code === "VALIDATION_ERROR" ? Object.keys(error.fields ?? {}).filter((k) => /^[A-Za-z0-9.]{1,40}$/.test(k)).slice(0, 8) : [];
    return `error=${error.code}${fields.length ? `&fields=${fields.join(",")}` : ""}`;
  }
  throw error;
}

function idOf(data: FormData): string {
  const id = text(data, "quoteId");
  if (!isUuid(id)) notFound();
  return id;
}

const idempotencyKey = (data: FormData): string | null => text(data, "idempotencyKey") || null;
const done = (id: string, query: string): never => redirect(`/admin/quotes/${id}?${query}`);

export async function createQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const validUntil = instant(text(data, "validUntil"));
  const leadId = text(data, "leadId");
  let id: string;
  try {
    const created = await createQuote(getDb(), staff, {
      organizationId: text(data, "organizationId"),
      ...(leadId ? { leadId } : {}),
      ...(validUntil ? { validUntil } : {}),
      ...holdHours(data),
      lines: readLines(data),
    });
    id = created.quote.id;
  } catch (error) {
    return redirect(`/admin/quotes/new?${failureQuery(error)}`);
  }
  redirect(`/admin/quotes/${id}?notice=created`);
}

export async function updateDraftAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  const validUntil = instant(text(data, "validUntil"));
  let query = "notice=saved";
  try {
    await updateQuote(getDb(), staff, id, {
      expectedVersion: whole(text(data, "expectedVersion")),
      validUntil: validUntil ?? null,
      ...holdHours(data),
      lines: readLines(data),
    });
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function sendQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let query = "notice=sent";
  try {
    await sendQuote(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")) });
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function holdQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let query = "notice=held";
  try {
    const result = await holdQuote(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")) }, { idempotencyKey: idempotencyKey(data) });
    if (result.replayed) query = "notice=held-replayed";
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function releaseHoldAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let query = "notice=released";
  try {
    await releaseQuoteHold(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")) }, { idempotencyKey: idempotencyKey(data) });
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function confirmQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  const received = instant(text(data, "acceptanceReceivedAt"));
  const note = text(data, "note");
  let query = "notice=confirmed";
  try {
    const result = await confirmQuote(
      getDb(),
      staff,
      id,
      {
        expectedVersion: whole(text(data, "expectedVersion")),
        termsVersion: text(data, "termsVersion"),
        contractRef: text(data, "contractRef"),
        acceptanceReceivedAt: received ?? "",
        ...(note ? { note } : {}),
      },
      { idempotencyKey: idempotencyKey(data) },
    );
    if (result.replayed) query = "notice=confirmed-replayed";
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function closeQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  const status = text(data, "status");
  let query = status === "DECLINED" ? "notice=declined" : "notice=withdrawn";
  try {
    await closeQuote(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")), status, reason: text(data, "reason") });
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function amendQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  let target = id;
  let query = "notice=amended";
  try {
    const next = await amendQuote(getDb(), staff, id, { expectedVersion: whole(text(data, "expectedVersion")) });
    target = next.quote.id;
  } catch (error) {
    query = failureQuery(error);
  }
  done(target, query);
}

export async function linkQuoteAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const id = idOf(data);
  const staff = await requirePageStaff();
  const leadId = text(data, "leadId");
  const organizationId = text(data, "organizationId");
  let query = "notice=linked";
  try {
    await linkQuote(getDb(), staff, id, {
      expectedVersion: whole(text(data, "expectedVersion")),
      ...(data.get("unlinkLead") === "on" ? { leadId: null } : leadId ? { leadId } : {}),
      ...(organizationId ? { organizationId } : {}),
    });
  } catch (error) {
    query = failureQuery(error);
  }
  done(id, query);
}

export async function expireDueAction(): Promise<void> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  let query: string;
  try {
    const result = await expireDueHoldsAction(getDb(), staff, {});
    query = `notice=expired&quotes=${result.expiredQuotes}&holds=${result.expiredHolds + result.releasedHolds}`;
  } catch (error) {
    query = failureQuery(error);
  }
  redirect(`/admin/quotes?${query}`);
}
