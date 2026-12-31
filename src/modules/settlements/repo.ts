import "server-only";
import { and, asc, desc, eq, exists, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { auditEvent, booking, bookingLine, hostAgreement, invoice, paymentAdjustment, paymentRecord, placement, quoteLine, settlement, settlementPayout, site } from "@/db/schema";
import type { AgreementInput, BookingInput } from "./types";

export type SettlementRow = typeof settlement.$inferSelect;
export type AgreementRow = typeof hostAgreement.$inferSelect;
export type PayoutRow = typeof settlementPayout.$inferSelect;
export type SettlementPatch = Partial<typeof settlement.$inferInsert>;

export async function findSite(executor: DbExecutor, id: string) {
  const [row] = await executor.select({ id: site.id, internalName: site.internalName, publicTitle: site.publicTitle }).from(site).where(eq(site.id, id)).limit(1);
  return row ?? null;
}

/** Serializes everything that writes statements or agreements for one site (version numbering, revision numbering). */
export async function lockSite(tx: DbExecutor, id: string) {
  const [row] = await tx.select({ id: site.id, internalName: site.internalName, publicTitle: site.publicTitle }).from(site).where(eq(site.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function sitesByIds(executor: DbExecutor, ids: string[]) {
  if (ids.length === 0) return new Map<string, { internalName: string; publicTitle: string }>();
  const rows = await executor.select({ id: site.id, internalName: site.internalName, publicTitle: site.publicTitle }).from(site).where(inArray(site.id, ids));
  return new Map(rows.map((r) => [r.id, { internalName: r.internalName, publicTitle: r.publicTitle }]));
}

// ---------------------------------------------------------------- agreements

export async function agreementsOfSite(executor: DbExecutor, siteId: string): Promise<AgreementRow[]> {
  return executor.select().from(hostAgreement).where(eq(hostAgreement.siteId, siteId)).orderBy(desc(hostAgreement.version));
}

export async function findAgreement(executor: DbExecutor, id: string): Promise<AgreementRow | null> {
  const [row] = await executor.select().from(hostAgreement).where(eq(hostAgreement.id, id)).limit(1);
  return row ?? null;
}

export async function nextAgreementVersion(tx: DbExecutor, siteId: string): Promise<number> {
  const [row] = await tx.select({ v: sql<number>`coalesce(max(${hostAgreement.version}), 0)::int` }).from(hostAgreement).where(eq(hostAgreement.siteId, siteId));
  return (row?.v ?? 0) + 1;
}

export async function insertAgreement(tx: DbExecutor, values: typeof hostAgreement.$inferInsert): Promise<AgreementRow> {
  const [row] = await tx.insert(hostAgreement).values(values).returning();
  if (!row) throw new Error("agreement insert returned no row");
  return row;
}

export const toAgreementInput = (a: AgreementRow): AgreementInput => ({
  id: a.id,
  version: a.version,
  shareBps: a.shareBps,
  signedConfirmed: a.signedConfirmed,
  effectiveFrom: a.effectiveFrom,
  effectiveTo: a.effectiveTo,
  agreementReference: a.agreementReference,
  signedOn: a.signedOn,
  allocationMethod: a.allocationMethod,
});

/**
 * The agreement that applies to a statement period: the newest version that covers the whole month, otherwise the newest version that overlaps it
 * (the calculator then blocks with AGREEMENT_NOT_EFFECTIVE), otherwise none (AGREEMENT_MISSING). Dates are compared as ISO date strings.
 */
export function pickAgreement(rows: AgreementRow[], periodStart: string, periodEnd: string): AgreementRow | null {
  const newestFirst = [...rows].sort((a, b) => b.version - a.version);
  const covers = (a: AgreementRow) => a.effectiveFrom <= periodStart && (a.effectiveTo === null || a.effectiveTo >= periodEnd);
  const overlaps = (a: AgreementRow) => a.effectiveFrom < periodEnd && (a.effectiveTo === null || a.effectiveTo > periodStart);
  return newestFirst.find(covers) ?? newestFirst.find(overlaps) ?? null;
}

// ---------------------------------------------------------------- calculator inputs

const big = (n: number | string): bigint => BigInt(n);

/**
 * Every booking that has a line on one of the site's placements and at least one payment record, with all of its lines (other sites and walls stay
 * because they form the allocation denominator), its live invoice (or the newest void one) and that invoice's payments and adjustments.
 */
export async function loadBookingInputs(executor: DbExecutor, siteId: string): Promise<BookingInput[]> {
  const bookingIds = (
    await executor
      .select({ id: bookingLine.bookingId })
      .from(bookingLine)
      .innerJoin(placement, eq(placement.id, bookingLine.placementId))
      .where(
        and(
          eq(placement.siteId, siteId),
          exists(executor.select({ one: sql`1` }).from(invoice).innerJoin(paymentRecord, eq(paymentRecord.invoiceId, invoice.id)).where(eq(invoice.bookingId, bookingLine.bookingId))),
        ),
      )
      .groupBy(bookingLine.bookingId)
  ).map((r) => r.id);
  if (bookingIds.length === 0) return [];

  const [bookings, lines, invoices] = await Promise.all([
    executor.select({ id: booking.id, reference: booking.reference }).from(booking).where(inArray(booking.id, bookingIds)),
    executor
      .select({
        id: bookingLine.id,
        bookingId: bookingLine.bookingId,
        siteId: placement.siteId,
        placementId: bookingLine.placementId,
        format: placement.format,
        mediaPesewas: bookingLine.mediaPesewas,
        productionPesewas: bookingLine.productionPesewas,
        discountPesewas: bookingLine.discountPesewas,
        taxPesewas: bookingLine.taxPesewas,
        amountPesewas: bookingLine.amountPesewas,
        allocationRationale: quoteLine.allocationRationale,
      })
      .from(bookingLine)
      .innerJoin(placement, eq(placement.id, bookingLine.placementId))
      .innerJoin(quoteLine, eq(quoteLine.id, bookingLine.quoteLineId))
      .where(inArray(bookingLine.bookingId, bookingIds)),
    executor.select().from(invoice).where(inArray(invoice.bookingId, bookingIds)).orderBy(desc(invoice.issuedAt), desc(invoice.id)),
  ]);

  const chosen = new Map<string, typeof invoice.$inferSelect>();
  for (const inv of invoices) {
    const current = chosen.get(inv.bookingId);
    if (!current || (current.state !== "ISSUED" && inv.state === "ISSUED")) chosen.set(inv.bookingId, inv);
  }
  const invoiceIds = [...chosen.values()].map((i) => i.id);
  const [payments, adjustments] = invoiceIds.length
    ? await Promise.all([
        executor.select().from(paymentRecord).where(inArray(paymentRecord.invoiceId, invoiceIds)).orderBy(asc(paymentRecord.id)),
        executor.select().from(paymentAdjustment).where(inArray(paymentAdjustment.invoiceId, invoiceIds)).orderBy(asc(paymentAdjustment.id)),
      ])
    : [[], []];

  const out: BookingInput[] = [];
  for (const b of bookings) {
    const inv = chosen.get(b.id);
    if (!inv) continue;
    out.push({
      id: b.id,
      reference: b.reference,
      invoiceId: inv.id,
      invoiceState: inv.state,
      invoiceTotalPesewas: big(inv.totalPesewas),
      lines: lines
        .filter((l) => l.bookingId === b.id)
        .map((l) => ({
          id: l.id,
          siteId: l.siteId,
          placementId: l.placementId,
          format: l.format,
          mediaPesewas: big(l.mediaPesewas),
          productionPesewas: big(l.productionPesewas),
          discountPesewas: big(l.discountPesewas),
          taxPesewas: big(l.taxPesewas),
          amountPesewas: big(l.amountPesewas),
          allocationRationale: l.allocationRationale,
        })),
      payments: payments
        .filter((p) => p.invoiceId === inv.id)
        .map((p) => ({
          id: p.id,
          state: p.state,
          amountPesewas: big(p.amountPesewas),
          verifiedAt: p.verifiedAt ? p.verifiedAt.toISOString() : null,
          reference: p.reference,
          adjustments: adjustments
            .filter((a) => a.paymentRecordId === p.id)
            .map((a) => ({ id: a.id, kind: a.kind, amountPesewas: big(a.amountPesewas), recordedAt: a.createdAt.toISOString() })),
        })),
    });
  }
  return out;
}

// ---------------------------------------------------------------- settlements

export async function findSettlement(executor: DbExecutor, id: string): Promise<SettlementRow | null> {
  const [row] = await executor.select().from(settlement).where(eq(settlement.id, id)).limit(1);
  return row ?? null;
}

export async function lockSettlement(tx: DbExecutor, id: string): Promise<SettlementRow | null> {
  const [row] = await tx.select().from(settlement).where(eq(settlement.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function insertSettlement(tx: DbExecutor, values: typeof settlement.$inferInsert): Promise<SettlementRow> {
  const [row] = await tx.insert(settlement).values(values).returning();
  if (!row) throw new Error("settlement insert returned no row");
  return row;
}

export async function updateSettlement(tx: DbExecutor, id: string, expectedVersion: number, patch: SettlementPatch): Promise<SettlementRow | null> {
  const [row] = await tx
    .update(settlement)
    .set({ ...patch, version: sql`${settlement.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(settlement.id, id), eq(settlement.version, expectedVersion)))
    .returning();
  return row ?? null;
}

export async function revisionsOf(executor: DbExecutor, siteId: string, periodStart: string, periodEnd: string): Promise<SettlementRow[]> {
  return executor
    .select()
    .from(settlement)
    .where(and(eq(settlement.siteId, siteId), eq(settlement.periodStart, periodStart), eq(settlement.periodEnd, periodEnd)))
    .orderBy(asc(settlement.revision));
}

export type ListFilter = { siteId?: string; periodStart?: string; status?: SettlementRow["status"]; limit: number };

export async function listSettlements(executor: DbExecutor, f: ListFilter): Promise<SettlementRow[]> {
  const where = [
    ...(f.siteId ? [eq(settlement.siteId, f.siteId)] : []),
    ...(f.periodStart ? [eq(settlement.periodStart, f.periodStart)] : []),
    ...(f.status ? [eq(settlement.status, f.status)] : []),
  ];
  return executor
    .select()
    .from(settlement)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(settlement.periodStart), desc(settlement.createdAt), desc(settlement.id))
    .limit(f.limit);
}

export async function payoutOf(executor: DbExecutor, settlementId: string): Promise<PayoutRow | null> {
  const [row] = await executor.select().from(settlementPayout).where(eq(settlementPayout.settlementId, settlementId)).limit(1);
  return row ?? null;
}

/** Total of payouts recorded against earlier revisions of the same site and month. Payouts are append-only, so this only grows. */
export async function previouslyPaid(executor: DbExecutor, row: SettlementRow): Promise<bigint> {
  const [r] = await executor
    .select({ total: sql<string>`coalesce(sum(${settlementPayout.amountPesewas}), 0)::text` })
    .from(settlementPayout)
    .innerJoin(settlement, eq(settlement.id, settlementPayout.settlementId))
    .where(and(eq(settlement.siteId, row.siteId), eq(settlement.periodStart, row.periodStart), eq(settlement.periodEnd, row.periodEnd), sql`${settlement.revision} < ${row.revision}`));
  return BigInt(r?.total ?? "0");
}

export async function insertPayout(tx: DbExecutor, values: typeof settlementPayout.$inferInsert): Promise<PayoutRow> {
  const [row] = await tx.insert(settlementPayout).values(values).returning();
  if (!row) throw new Error("payout insert returned no row");
  return row;
}

export async function timelineOf(executor: DbExecutor, entityId: string) {
  return executor
    .select({ id: auditEvent.id, action: auditEvent.action, actorId: auditEvent.actorId, metadata: auditEvent.metadata, occurredAt: auditEvent.occurredAt })
    .from(auditEvent)
    .where(and(eq(auditEvent.entityType, "settlement"), eq(auditEvent.entityId, entityId)))
    .orderBy(desc(auditEvent.occurredAt), desc(auditEvent.id))
    .limit(100);
}
