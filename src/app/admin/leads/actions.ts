"use server";

import { notFound, redirect } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { addNote, updateLead } from "@/modules/leads/admin-service";
import { isUuid } from "@/modules/leads/query";
import { deliverForLead } from "@/modules/notifications/dispatch";
import { outboxResourceId, retryOutbox } from "@/modules/notifications/admin-service";

// Server actions call the same services as the Route Handlers. Next.js checks the Origin header of
// action posts; the service re-verifies the staff row in the database as well.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};

function leadIdOf(data: FormData): string {
  const id = text(data, "leadId");
  if (!isUuid(id)) notFound();
  return id;
}

const back = (id: string, query: Record<string, string>): never =>
  redirect(`/admin/leads/${id}?${new URLSearchParams(query).toString()}`);

/** Maps a typed service error to allowlisted query codes; messages are rendered from static text on the page. */
function failure(id: string, error: unknown): never {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    const field = error.fields ? Object.keys(error.fields)[0] : undefined;
    return back(id, { error: error.code, ...(field ? { field } : {}) });
  }
  throw error;
}

async function run(id: string, notice: string, work: () => Promise<unknown>): Promise<never> {
  try {
    await work();
  } catch (error) {
    failure(id, error);
  }
  return back(id, { notice });
}

const versionOf = (data: FormData): number => Number(text(data, "expectedVersion"));

export async function changeStateAction(data: FormData): Promise<void> {
  const id = leadIdOf(data);
  const staff = await requirePageStaff();
  const reason = text(data, "reason").trim();
  await run(id, "state", () =>
    updateLead(getDb(), staff, id, { expectedVersion: versionOf(data), state: text(data, "state"), ...(reason ? { reason } : {}) }),
  );
}

export async function assignAction(data: FormData): Promise<void> {
  const id = leadIdOf(data);
  const staff = await requirePageStaff();
  const assignedStaffId = text(data, "assignee") === "me" ? staff.userId : null;
  await run(id, "assigned", () => updateLead(getDb(), staff, id, { expectedVersion: versionOf(data), assignedStaffId }));
}

export async function followUpAction(data: FormData): Promise<void> {
  const id = leadIdOf(data);
  const staff = await requirePageStaff();
  const date = text(data, "followUpDate");
  const clear = text(data, "intent") === "clear";
  // Africa/Accra is UTC+0, so a date maps to 09:00 UTC.
  const followUpAt = clear ? null : /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T09:00:00.000Z` : "invalid";
  await run(id, clear ? "followup-cleared" : "followup", () =>
    updateLead(getDb(), staff, id, { expectedVersion: versionOf(data), followUpAt }),
  );
}

export async function addNoteAction(data: FormData): Promise<void> {
  const id = leadIdOf(data);
  const staff = await requirePageStaff();
  await run(id, "note", () => addNote(getDb(), staff, id, { body: text(data, "body") }));
}

export async function retryOutboxAction(data: FormData): Promise<void> {
  const id = leadIdOf(data);
  const staff = await requirePageStaff();
  const outboxId = text(data, "outboxId");
  await run(id, "retried", async () => {
    const db = getDb();
    // The row must belong to the lead being viewed. A mismatch is reported as not found.
    if ((await outboxResourceId(db, outboxId)) !== id) throw new AdminError("NOT_FOUND", "Notification not found.");
    await retryOutbox(db, staff, outboxId);
    // Optional immediate attempt. Never throws; the worker picks it up otherwise.
    await deliverForLead(id);
  });
}
