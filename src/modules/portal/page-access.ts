import "server-only";
import { getDb } from "@/db/client";
import { organizationOfBooking } from "@/modules/creatives/http";
import { getCurrentMembership, type MemberAccessContext } from "@/modules/identity/membership-access";
import { isUuid } from "@/modules/leads/query";
import { listPortalOrganizations } from "./service";
import type { PortalOrganizationChoice } from "./types";

/**
 * Access decisions for the /portal pages (ADR 0011). Membership is re-read from the database on every call. The organization comes from the
 * caller's own memberships on the server: `?organization=` only selects among them, and a booking page uses the booking's owner, which must be
 * one of the caller's memberships. A foreign and a nonexistent booking give the same "notfound".
 */
export type PortalPageAccess =
  | { kind: "signin" }
  | { kind: "denied" }
  | { kind: "notfound" }
  | { kind: "choose"; organizations: PortalOrganizationChoice[] }
  | { kind: "ok"; member: MemberAccessContext; organizations: PortalOrganizationChoice[] };

const single = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

export async function resolvePortalListAccess(organizationParam: string | string[] | undefined): Promise<PortalPageAccess> {
  const requested = single(organizationParam);
  const decision = await getCurrentMembership(requested ? requested : undefined);
  if (!decision.allowed) return decision.reason === "NO_SESSION" || decision.reason === "SESSION_EXPIRED" ? { kind: "signin" } : { kind: "denied" };
  const organizations = await listPortalOrganizations(getDb(), decision.member.userId);
  if (!requested && organizations.length > 1) return { kind: "choose", organizations };
  return { kind: "ok", member: decision.member, organizations };
}

export async function resolvePortalBookingAccess(bookingId: string): Promise<PortalPageAccess> {
  const first = await getCurrentMembership();
  if (!first.allowed) return first.reason === "NO_SESSION" || first.reason === "SESSION_EXPIRED" ? { kind: "signin" } : { kind: "denied" };
  const owner = isUuid(bookingId) ? await organizationOfBooking(getDb(), bookingId) : null;
  if (!owner) return { kind: "notfound" };
  const decision = await getCurrentMembership(owner);
  if (!decision.allowed) return { kind: "notfound" };
  const organizations = await listPortalOrganizations(getDb(), decision.member.userId);
  return { kind: "ok", member: decision.member, organizations };
}
