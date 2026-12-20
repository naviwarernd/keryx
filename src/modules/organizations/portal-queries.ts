import "server-only";
import { and, asc, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, organization } from "@/db/schema";
import type { MemberContext } from "@/modules/identity/membership-policy";

/**
 * Representative organization-scoped reads. The organization id always comes from the verified MemberContext
 * (never from a request) and is applied in the SQL WHERE clause, so a row of another organization is never
 * selected, even when its id is known. A lookup by id that belongs elsewhere returns null, which callers map to 404.
 */

export async function getOwnOrganization(db: DbExecutor, member: Pick<MemberContext, "organizationId">) {
  const [row] = await db
    .select({ id: organization.id, displayName: organization.displayName })
    .from(organization)
    .where(eq(organization.id, member.organizationId))
    .limit(1);
  return row ?? null;
}

export async function listOwnBookings(db: DbExecutor, member: Pick<MemberContext, "organizationId">) {
  return db
    .select({ id: booking.id, reference: booking.reference, status: booking.status, startDate: booking.startDate, endDate: booking.endDate })
    .from(booking)
    .where(eq(booking.organizationId, member.organizationId))
    .orderBy(asc(booking.startDate), asc(booking.id));
}

export async function getOwnBooking(db: DbExecutor, member: Pick<MemberContext, "organizationId">, bookingId: string) {
  const [row] = await db
    .select({ id: booking.id, reference: booking.reference, status: booking.status, startDate: booking.startDate, endDate: booking.endDate })
    .from(booking)
    .where(and(eq(booking.id, bookingId), eq(booking.organizationId, member.organizationId)))
    .limit(1);
  return row ?? null;
}
