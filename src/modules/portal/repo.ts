import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { auditEvent, booking, bookingActivation, bookingLine, creativeVersion, fileAsset, invoice, lead, membership, organization, paymentRecord, placement, quote, site, user } from "@/db/schema";

/**
 * Organization-scoped SQL for the portal read models (Release B7). The organization id always comes from the verified membership claim, is applied in
 * the WHERE clause (or a join on the booking) of EVERY query and is never read from a request body. Columns are listed by name: nothing here selects a whole row
 * into a DTO. Rows of another organization are never selected, so a foreign id and a missing id are the same "not found".
 */

export type OwnBookingRow = typeof booking.$inferSelect;

export async function listOwnBookingRows(db: DbExecutor, organizationId: string, limit: number): Promise<OwnBookingRow[]> {
  return db.select().from(booking).where(eq(booking.organizationId, organizationId)).orderBy(desc(booking.confirmedAt), desc(booking.id)).limit(limit);
}

export async function findOwnBookingRow(db: DbExecutor, organizationId: string, bookingId: string) {
  const [row] = await db
    .select({ b: booking, quoteReference: quote.reference, currency: quote.currency, subtotalPesewas: quote.subtotalPesewas, taxPesewas: quote.taxPesewas, totalPesewas: quote.totalPesewas, quoteAcceptedAt: quote.acceptedAt, quoteReceivedAt: quote.acceptanceReceivedAt })
    .from(booking)
    .innerJoin(quote, eq(quote.id, booking.quoteId))
    .where(and(eq(booking.id, bookingId), eq(booking.organizationId, organizationId)))
    .limit(1);
  return row ?? null;
}

/** Public placement facts and the agreed line amounts for bookings of this organization. */
export async function placementLines(db: DbExecutor, organizationId: string, bookingIds: string[]) {
  if (bookingIds.length === 0) return [];
  return db
    .select({
      bookingId: bookingLine.bookingId,
      title: placement.publicTitle,
      area: site.area,
      format: placement.format,
      startDate: bookingLine.startDate,
      endDate: bookingLine.endDate,
      quantity: bookingLine.bookedQuantity,
      widthMm: placement.widthMm,
      heightMm: placement.heightMm,
      resolutionWidthPx: placement.resolutionWidthPx,
      resolutionHeightPx: placement.resolutionHeightPx,
      orientation: placement.orientation,
      creativeSpec: placement.creativeSpecPublic,
      unitRatePesewas: bookingLine.unitRatePesewas,
      mediaPesewas: bookingLine.mediaPesewas,
      productionPesewas: bookingLine.productionPesewas,
      discountPesewas: bookingLine.discountPesewas,
      taxPesewas: bookingLine.taxPesewas,
      amountPesewas: bookingLine.amountPesewas,
    })
    .from(bookingLine)
    .innerJoin(booking, eq(booking.id, bookingLine.bookingId))
    .innerJoin(placement, eq(placement.id, bookingLine.placementId))
    .innerJoin(site, eq(site.id, placement.siteId))
    .where(and(inArray(bookingLine.bookingId, bookingIds), eq(booking.organizationId, organizationId)))
    .orderBy(bookingLine.startDate, placement.publicTitle, bookingLine.id);
}

/** Creative versions of one own booking, newest first. The asset join repeats the organization check. */
export async function creativeVersionsOf(db: DbExecutor, organizationId: string, bookingId: string) {
  return db
    .select({
      id: creativeVersion.id,
      versionNo: creativeVersion.versionNo,
      status: creativeVersion.status,
      createdAt: creativeVersion.createdAt,
      mime: creativeVersion.mime,
      widthPx: creativeVersion.widthPx,
      heightPx: creativeVersion.heightPx,
      decisionAt: creativeVersion.decisionAt,
      rejectionReason: creativeVersion.rejectionReason,
      fileAssetId: creativeVersion.fileAssetId,
      assetStatus: fileAsset.status,
    })
    .from(creativeVersion)
    .innerJoin(booking, eq(booking.id, creativeVersion.bookingId))
    .innerJoin(fileAsset, and(eq(fileAsset.id, creativeVersion.fileAssetId), eq(fileAsset.organizationId, booking.organizationId)))
    .where(and(eq(creativeVersion.bookingId, bookingId), eq(booking.organizationId, organizationId)))
    .orderBy(desc(creativeVersion.versionNo), desc(creativeVersion.createdAt), desc(creativeVersion.id));
}

/** The latest time a VERIFIED payment was recorded on the invoice. Only a timestamp leaves this function. */
export async function lastVerifiedPaymentAt(db: DbExecutor, invoiceId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: sql<Date | null>`max(${paymentRecord.verifiedAt})` })
    .from(paymentRecord)
    .where(and(eq(paymentRecord.invoiceId, invoiceId), eq(paymentRecord.state, "VERIFIED")));
  return row?.at ? new Date(row.at) : null;
}

export async function activationTime(db: DbExecutor, bookingId: string): Promise<Date | null> {
  const [row] = await db.select({ at: bookingActivation.activatedAt }).from(bookingActivation).where(eq(bookingActivation.bookingId, bookingId)).limit(1);
  return row?.at ?? null;
}

/** Earliest recorded time of each lifecycle audit action of the booking (action and time only, never metadata). */
export async function lifecycleTimes(db: DbExecutor, bookingId: string): Promise<Map<string, Date>> {
  const rows = await db
    .select({ action: auditEvent.action, at: sql<Date>`min(${auditEvent.occurredAt})` })
    .from(auditEvent)
    .where(and(eq(auditEvent.entityType, "booking"), eq(auditEvent.entityId, bookingId), inArray(auditEvent.action, ["BOOKING_SCHEDULED", "BOOKING_COMPLETED"])))
    .groupBy(auditEvent.action);
  return new Map(rows.map((r) => [r.action, new Date(r.at)]));
}

/** The issued invoice (at most one) of an own booking. */
export async function issuedInvoice(db: DbExecutor, bookingId: string) {
  const [row] = await db
    .select({ id: invoice.id, reference: invoice.reference, currency: invoice.currency, subtotalPesewas: invoice.subtotalPesewas, taxPesewas: invoice.taxPesewas, totalPesewas: invoice.totalPesewas, issuedAt: invoice.issuedAt })
    .from(invoice)
    .where(and(eq(invoice.bookingId, bookingId), eq(invoice.state, "ISSUED")))
    .limit(1);
  return row ?? null;
}

/** The caller's own ACTIVE memberships in ACTIVE organizations (the organization chooser). Filtered by user id in SQL. */
export async function activeMembershipsOf(db: DbExecutor, userId: string) {
  return db
    .select({ id: organization.id, displayName: organization.displayName, role: membership.role })
    .from(membership)
    .innerJoin(organization, eq(organization.id, membership.organizationId))
    .innerJoin(user, eq(user.id, membership.userId))
    .where(and(eq(membership.userId, userId), eq(membership.status, "ACTIVE"), eq(organization.lifecycle, "ACTIVE"), eq(user.emailVerified, true)))
    .orderBy(organization.displayName, organization.id);
}

// ---------------------------------------------------------------- renewal

/** Serializes renewal requests per booking so concurrent requests produce one lead. Released at commit. */
export async function lockRenewals(tx: DbExecutor, bookingId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"renewal:" + bookingId}))`);
}

export async function renewalContext(tx: DbExecutor, organizationId: string, bookingId: string) {
  const [row] = await tx
    .select({ status: booking.status, organizationName: organization.displayName })
    .from(booking)
    .innerJoin(organization, eq(organization.id, booking.organizationId))
    .where(and(eq(booking.id, bookingId), eq(booking.organizationId, organizationId)))
    .limit(1);
  if (!row) return null;
  const [first] = await tx
    .select({ placementId: bookingLine.placementId, area: site.area })
    .from(bookingLine)
    .innerJoin(placement, eq(placement.id, bookingLine.placementId))
    .innerJoin(site, eq(site.id, placement.siteId))
    .where(eq(bookingLine.bookingId, bookingId))
    .orderBy(bookingLine.startDate, bookingLine.id)
    .limit(1);
  return { ...row, placementId: first?.placementId ?? null, area: first?.area ?? null };
}

export async function accountOf(tx: DbExecutor, userId: string) {
  const [row] = await tx.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId)).limit(1);
  return row ?? null;
}

/** An unfinished renewal lead for the booking (NEW, CONTACTED or QUALIFIED). Call under lockRenewals. */
export async function openRenewalLead(tx: DbExecutor, bookingId: string) {
  const [row] = await tx
    .select({ id: lead.id, reference: lead.reference })
    .from(lead)
    .where(and(eq(lead.sourceBookingId, bookingId), eq(lead.source, "portal_renewal"), inArray(lead.state, ["NEW", "CONTACTED", "QUALIFIED"])))
    .orderBy(desc(lead.createdAt))
    .limit(1);
  return row ?? null;
}
