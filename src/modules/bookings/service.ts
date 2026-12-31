import "server-only";
import { and, asc, count, desc, eq, inArray, or } from "drizzle-orm";
import type { Database } from "@/db/client";
import { auditEvent, booking, incident, invoice, organization, paymentRecord, quote } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import * as billingRepo from "@/modules/billing/repo";
import { invoiceBilling } from "@/modules/billing/service";
import { toSummary } from "@/modules/billing/pure";
import { toMoney } from "@/modules/quotes/pricing";
import { quoteZodFields } from "@/modules/quotes/schema";
import { isUuid } from "@/modules/leads/query";
import type { StaffContext } from "@/modules/identity/access";
import { bookingView } from "@/modules/reservations/service";
import { isBlocked, type BookingStatus } from "./pure";
import { openIncidentCountsByBooking } from "./repo";
import { listBookingsSchema } from "./schema";
import type { BookingDetail, BookingSummary } from "./types";

type Ctx = Pick<StaffContext, "userId">;

/** Staff list of bookings with the derived payment status of each live invoice. Read only. */
export async function listBookings(db: Database, ctx: Ctx, query: unknown): Promise<BookingSummary[]> {
  const parsed = listBookingsSchema.safeParse(query ?? {});
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw new AdminError("VALIDATION_ERROR", "Review the fields", quoteZodFields(parsed.error));
  const f = parsed.data;
  const rows = await db
    .select({ b: booking, organizationName: organization.displayName })
    .from(booking)
    .innerJoin(organization, eq(organization.id, booking.organizationId))
    .where(and(f.status ? eq(booking.status, f.status) : undefined, f.organizationId ? eq(booking.organizationId, f.organizationId) : undefined))
    .orderBy(desc(booking.confirmedAt), desc(booking.id))
    .limit(f.limit)
    .offset(f.offset);
  const ids = rows.map((r) => r.b.id);
  const invoices = ids.length ? await db.select().from(invoice).where(inArray(invoice.bookingId, ids)) : [];
  const live = new Map<string, (typeof invoices)[number]>();
  for (const i of invoices) {
    const prev = live.get(i.bookingId);
    if (!prev || (i.state === "ISSUED" && prev.state !== "ISSUED") || (i.state === prev.state && i.issuedAt > prev.issuedAt)) live.set(i.bookingId, i);
  }
  const incidentCounts = await openIncidentCountsByBooking(db, ids);
  const sums = await billingRepo.sumsOf(db, [...live.values()].map((i) => i.id));
  return rows.map((r): BookingSummary => {
    const inv = live.get(r.b.id) ?? null;
    const s = inv ? sums.get(inv.id)! : null;
    const summary = inv && s ? toSummary({ totalPesewas: BigInt(inv.totalPesewas), verifiedPesewas: s.verified, adjustedPesewas: s.adjusted, awaitingVerification: s.awaiting }) : null;
    return {
      id: r.b.id,
      reference: r.b.reference,
      status: r.b.status,
      organizationId: r.b.organizationId,
      organizationName: r.organizationName,
      startDate: r.b.startDate,
      endDate: r.b.endDate,
      confirmedAt: r.b.confirmedAt,
      version: r.b.version,
      invoice: inv ? { id: inv.id, reference: inv.reference, state: inv.state, totalPesewas: toMoney(inv.totalPesewas), currency: inv.currency } : null,
      paymentStatus: summary?.status ?? null,
      overpaid: summary?.overpaid ?? false,
      awaitingVerification: summary?.awaitingVerification ?? 0,
      blocked: isBlocked(r.b.status as BookingStatus, incidentCounts.get(r.b.id) ?? 0),
    };
  });
}

/** Staff detail of one booking: lines, every invoice with payments and adjustments, and the derived payment summary. */
export async function getBookingDetail(db: Database, ctx: Ctx, id: string): Promise<BookingDetail> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Booking not found.");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ b: booking, organizationName: organization.displayName, quoteReference: quote.reference })
      .from(booking)
      .innerJoin(organization, eq(organization.id, booking.organizationId))
      .innerJoin(quote, eq(quote.id, booking.quoteId))
      .where(eq(booking.id, id))
      .limit(1);
    if (!row) throw new AdminError("NOT_FOUND", "Booking not found.");
    const view = await bookingView(tx, row.b);
    const invoiceRows = await billingRepo.invoicesOfBooking(tx, id);
    const invoices = [];
    for (const i of invoiceRows) invoices.push(await invoiceBilling(tx, i));
    const issued = invoices.find((i) => i.invoice.state === "ISSUED");
    return {
      booking: { ...view, version: row.b.version, organizationName: row.organizationName, quoteReference: row.quoteReference, cancelledAt: row.b.cancelledAt, cancellationReason: row.b.cancellationReason },
      invoices,
      payment: issued?.summary ?? null,
    };
  });
}

export type TimelineEvent = { id: string; action: string; actorType: string; occurredAt: Date };

/** PII-free audit events for one booking, its invoices and their payments, oldest first. Reads ids only from rows of this booking. */
export async function getBookingTimeline(db: Database, ctx: Ctx, id: string): Promise<TimelineEvent[]> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Booking not found.");
  const invoices = await db.select({ id: invoice.id }).from(invoice).where(eq(invoice.bookingId, id));
  const invoiceIds = invoices.map((i) => i.id);
  const payments = invoiceIds.length ? await db.select({ id: paymentRecord.id }).from(paymentRecord).where(inArray(paymentRecord.invoiceId, invoiceIds)) : [];
  const paymentIds = payments.map((p) => p.id);
  return db
    .select({ id: auditEvent.id, action: auditEvent.action, actorType: auditEvent.actorType, occurredAt: auditEvent.occurredAt })
    .from(auditEvent)
    .where(
      or(
        and(eq(auditEvent.entityType, "booking"), eq(auditEvent.entityId, id)),
        invoiceIds.length ? and(eq(auditEvent.entityType, "invoice"), inArray(auditEvent.entityId, invoiceIds)) : undefined,
        paymentIds.length ? and(eq(auditEvent.entityType, "payment"), inArray(auditEvent.entityId, paymentIds)) : undefined,
      ),
    )
    .orderBy(asc(auditEvent.occurredAt), asc(auditEvent.id))
    .limit(200);
}

/** Real counters for the Operations overview: reported payments awaiting verification and open incidents. Holds due and approvals expiring are not counted here. */
export async function operationsCounts(db: Database, ctx: Ctx): Promise<{ paymentsAwaitingVerification: number; openIncidents: number }> {
  await assertActiveAdmin(db, ctx);
  const [[p], [i]] = await Promise.all([
    db.select({ n: count() }).from(paymentRecord).where(eq(paymentRecord.state, "REPORTED")),
    db.select({ n: count() }).from(incident).where(eq(incident.state, "OPEN")),
  ]);
  return { paymentsAwaitingVerification: Number(p?.n ?? 0), openIncidents: Number(i?.n ?? 0) };
}
