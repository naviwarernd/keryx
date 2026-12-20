"use server";

import { notFound, redirect } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { getDb } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { isUuid } from "@/modules/leads/query";
import { createOrganization, revokeInvitation, revokeMembership } from "@/modules/organizations/service";
import { requirePortalFlag } from "./guard";

// Server actions call the same services as the Route Handlers. The flag is checked before anything else,
// and the service re-verifies the staff row in the database.

const text = (data: FormData, key: string): string => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};

function failureCode(error: unknown): string {
  if (error instanceof AdminError) {
    if (error.code === "NOT_FOUND") notFound();
    return error.code;
  }
  throw error;
}

export async function createOrganizationAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const billingName = text(data, "billingName").trim();
  const billingContact = text(data, "billingContact").trim();
  let id: string;
  try {
    const created = await createOrganization(getDb(), staff, {
      displayName: text(data, "displayName"),
      ...(billingName ? { billingName } : {}),
      ...(billingContact ? { billingContact } : {}),
    });
    id = created.id;
  } catch (error) {
    return redirect(`/admin/organizations?error=${failureCode(error)}`);
  }
  redirect(`/admin/organizations/${id}?notice=created`);
}

function orgIdOf(data: FormData): string {
  const id = text(data, "organizationId");
  if (!isUuid(id)) notFound();
  return id;
}

export async function revokeInvitationAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const orgId = orgIdOf(data);
  const staff = await requirePageStaff();
  let query = "notice=invitation-revoked";
  try {
    await revokeInvitation(getDb(), staff, orgId, text(data, "invitationId"));
  } catch (error) {
    query = `error=${failureCode(error)}`;
  }
  redirect(`/admin/organizations/${orgId}?${query}`);
}

export async function revokeMemberAction(data: FormData): Promise<void> {
  requirePortalFlag();
  const orgId = orgIdOf(data);
  const staff = await requirePageStaff();
  let query = "notice=member-revoked";
  try {
    await revokeMembership(getDb(), staff, orgId, text(data, "userId"), { expectedVersion: Number(text(data, "expectedVersion")) });
  } catch (error) {
    query = `error=${failureCode(error)}`;
  }
  redirect(`/admin/organizations/${orgId}?${query}`);
}
