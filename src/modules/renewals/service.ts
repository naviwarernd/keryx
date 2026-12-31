import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import type { Database, DbExecutor } from "@/db/client";
import { booking, lead, quote } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { createQuoteInTx } from "@/modules/quotes/service";

/**
 * Renewals for staff (Release B10, ADR 0013). B7 turns a portal renewal request into a LEAD (source portal_renewal, linked to the booking it renews).
 * This module shows that linkage to staff and lets an admin start a NEW DRAFT quote for it through the B4 quote service. The quote carries the
 * organization and references the renewal lead (and through it the previous booking). It has no lines: no price, rate or dates are copied from the old
 * booking, nothing is held or reserved, and nothing is committed. There is no self-service renewal and no automatic rebooking.
 */

type Ctx = Pick<StaffContext, "userId">;
const OPEN_STATES = ["NEW", "CONTACTED", "QUALIFIED"] as const;

export type RenewalLink = {
  leadId: string;
  leadReference: string;
  leadState: string;
  source: "portal_renewal";
  createdAt: string;
  booking: { id: string; reference: string; status: string; organizationId: string };
  /** The quote started for this renewal, if any. */
  quote: { id: string; reference: string; status: string } | null;
};

async function linkFor(executor: DbExecutor, row: { id: string; reference: string; state: string; createdAt: Date; sourceBookingId: string }): Promise<RenewalLink | null> {
  const [b] = await executor.select({ id: booking.id, reference: booking.reference, status: booking.status, organizationId: booking.organizationId }).from(booking).where(eq(booking.id, row.sourceBookingId)).limit(1);
  if (!b) return null;
  const [q] = await executor.select({ id: quote.id, reference: quote.reference, status: quote.status }).from(quote).where(eq(quote.leadId, row.id)).orderBy(asc(quote.createdAt)).limit(1);
  return { leadId: row.id, leadReference: row.reference, leadState: row.state, source: "portal_renewal", createdAt: row.createdAt.toISOString(), booking: b, quote: q ?? null };
}

/** The renewal linkage of a lead (null for any lead that is not a portal renewal). No authorization: callers authorize. */
export async function renewalLinkOfLead(executor: DbExecutor, leadId: string): Promise<RenewalLink | null> {
  const [row] = await executor.select({ id: lead.id, reference: lead.reference, state: lead.state, createdAt: lead.createdAt, source: lead.source, sourceBookingId: lead.sourceBookingId }).from(lead).where(eq(lead.id, leadId)).limit(1);
  if (!row || row.source !== "portal_renewal" || !row.sourceBookingId) return null;
  return linkFor(executor, { ...row, sourceBookingId: row.sourceBookingId });
}

/** Staff read: renewal requests of one booking, newest first. Lead contact details are not part of this view. */
export async function renewalRequestsOfBooking(db: Database, ctx: Ctx, bookingId: string): Promise<RenewalLink[]> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(bookingId)) throw new AdminError("NOT_FOUND", "Booking not found.");
  const rows = await db
    .select({ id: lead.id, reference: lead.reference, state: lead.state, createdAt: lead.createdAt, sourceBookingId: lead.sourceBookingId })
    .from(lead)
    .where(and(eq(lead.source, "portal_renewal"), eq(lead.sourceBookingId, bookingId)))
    .orderBy(desc(lead.createdAt), desc(lead.id));
  const out: RenewalLink[] = [];
  for (const r of rows) {
    const link = await linkFor(db, { ...r, sourceBookingId: bookingId });
    if (link) out.push(link);
  }
  return out;
}

export type StartRenewalQuoteResult = { created: boolean; quoteId: string; quoteReference: string; leadId: string; previousBookingId: string };

/**
 * Starts the renewal quote of a portal renewal lead. One quote per renewal lead: a second call returns the existing quote (created: false) and writes
 * nothing. Runs under the lead row lock so concurrent calls make one quote. Prices are never copied: the founder prices the new quote like any other.
 */
export async function startRenewalQuote(db: Database, ctx: Ctx, leadId: string, requestId?: string, deps: { now?: Date } = {}): Promise<StartRenewalQuoteResult> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(leadId)) throw new AdminError("NOT_FOUND", "Lead not found.");
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [row] = await tx.select({ id: lead.id, state: lead.state, source: lead.source, sourceBookingId: lead.sourceBookingId }).from(lead).where(eq(lead.id, leadId)).for("update").limit(1);
    if (!row) throw new AdminError("NOT_FOUND", "Lead not found.");
    if (row.source !== "portal_renewal" || !row.sourceBookingId) throw new AdminError("INVALID_TRANSITION", "Only a portal renewal request can start a renewal quote.");
    const [existing] = await tx.select({ id: quote.id, reference: quote.reference }).from(quote).where(eq(quote.leadId, leadId)).orderBy(asc(quote.createdAt)).limit(1);
    if (existing) return { created: false, quoteId: existing.id, quoteReference: existing.reference, leadId, previousBookingId: row.sourceBookingId };
    if (!(OPEN_STATES as readonly string[]).includes(row.state)) throw new AdminError("INVALID_TRANSITION", `This renewal request is ${row.state.toLowerCase()}. Reopen it before starting a quote.`);
    const [prev] = await tx.select({ organizationId: booking.organizationId }).from(booking).where(eq(booking.id, row.sourceBookingId)).limit(1);
    if (!prev) throw new AdminError("NOT_FOUND", "The booking this request renews was not found.");
    const quoteId = await createQuoteInTx(tx, ctx, { organizationId: prev.organizationId, leadId }, now, requestId, { previousBookingId: row.sourceBookingId, renewal: true });
    const [created] = await tx.select({ reference: quote.reference }).from(quote).where(eq(quote.id, quoteId)).limit(1);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "lead", entityId: leadId, action: "RENEWAL_QUOTE_STARTED", metadata: { quoteId, previousBookingId: row.sourceBookingId }, requestId });
    return { created: true, quoteId, quoteReference: created?.reference ?? "", leadId, previousBookingId: row.sourceBookingId };
  });
}
