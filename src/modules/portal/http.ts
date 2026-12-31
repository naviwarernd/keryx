import "server-only";
import type { Database } from "@/db/client";
import { getAuth } from "@/modules/identity/auth";
import { isUuid } from "@/modules/leads/query";
import type { AdminRateRule } from "@/modules/admin/rate-limit";
import { headers as nextHeaders } from "next/headers";
import { listPortalOrganizations } from "./service";

/** Per-user bounds for the portal booking API. Reads are cheap but run several queries; a renewal writes a lead and an outbox row. */
export const PORTAL_BOOKING_READ_LIMIT: AdminRateRule = { purpose: "portal_booking_read", windowMs: 60_000, max: 120 };
export const PORTAL_RENEWAL_LIMIT: AdminRateRule = { purpose: "portal_renewal", windowMs: 15 * 60_000, max: 5 };

/**
 * Organization selection for requests that name no booking (ADR 0011). The organization is chosen on the server from the caller's OWN
 * memberships, never trusted from the client:
 *  - ?organization=<id> only selects among those memberships (a foreign, revoked or unknown id fails the membership check: 404);
 *  - with no choice, a user with exactly one membership gets it, and a user with several gets `selectionRequired` and NO organization data;
 *  - a user with none is a non-member: 404.
 * The returned function feeds portalMemberRoute, which then runs the full requireMember check for the chosen id.
 */
export function organizationSelector(request: Request): { organizationOf: (db: Database) => Promise<string | null>; selectionRequired: () => boolean } {
  let selectionRequired = false;
  return {
    selectionRequired: () => selectionRequired,
    organizationOf: async (db) => {
      const requested = new URL(request.url).searchParams.get("organization");
      if (requested !== null && requested !== "") return isUuid(requested) ? requested : null;
      const current = await getAuth().api.getSession({ headers: await nextHeaders() });
      if (!current) return null;
      const own = await listPortalOrganizations(db, current.session.userId);
      if (own.length === 0) return null;
      if (own.length > 1) selectionRequired = true;
      return own[0]!.id;
    },
  };
}
