import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { booking, invoice, paymentAdjustment, paymentRecord } from "@/db/schema";

export type InvoiceRow = typeof invoice.$inferSelect;
export type PaymentRow = typeof paymentRecord.$inferSelect;
export type AdjustmentRow = typeof paymentAdjustment.$inferSelect;
export type PaymentPatch = Partial<typeof paymentRecord.$inferInsert>;

export async function insertInvoice(tx: DbExecutor, values: typeof invoice.$inferInsert): Promise<InvoiceRow> {
  const [row] = await tx.insert(invoice).values(values).returning();
  if (!row) throw new Error("invoice insert returned no row");
  return row;
}

export async function findInvoice(executor: DbExecutor, id: string): Promise<InvoiceRow | null> {
  const [row] = await executor.select().from(invoice).where(eq(invoice.id, id)).limit(1);
  return row ?? null;
}

/** Lock order for billing: invoice first, then its payment rows. */
export async function lockInvoice(tx: DbExecutor, id: string): Promise<InvoiceRow | null> {
  const [row] = await tx.select().from(invoice).where(eq(invoice.id, id)).for("update").limit(1);
  return row ?? null;
}

/** Newest first. A VOID invoice may be followed by a reissue, so a booking can have several rows but only one ISSUED. */
export async function invoicesOfBooking(executor: DbExecutor, bookingId: string): Promise<InvoiceRow[]> {
  return executor.select().from(invoice).where(eq(invoice.bookingId, bookingId)).orderBy(desc(invoice.issuedAt), desc(invoice.id));
}

export async function bookingState(executor: DbExecutor, bookingId: string) {
  const [row] = await executor.select({ id: booking.id, status: booking.status, version: booking.version }).from(booking).where(eq(booking.id, bookingId)).limit(1);
  return row ?? null;
}

/** Locks the booking row (used by reissue so two reissues of one booking serialize). */
export async function lockBooking(tx: DbExecutor, bookingId: string) {
  const [row] = await tx.select({ id: booking.id, status: booking.status, quoteId: booking.quoteId }).from(booking).where(eq(booking.id, bookingId)).for("update").limit(1);
  return row ?? null;
}

export async function updateInvoiceRow(tx: DbExecutor, id: string, expectedVersion: number, patch: Partial<typeof invoice.$inferInsert>): Promise<InvoiceRow | null> {
  const [row] = await tx
    .update(invoice)
    .set({ ...patch, version: sql`${invoice.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(invoice.id, id), eq(invoice.version, expectedVersion)))
    .returning();
  return row ?? null;
}

export async function insertPayment(tx: DbExecutor, values: typeof paymentRecord.$inferInsert): Promise<PaymentRow> {
  const [row] = await tx.insert(paymentRecord).values(values).returning();
  if (!row) throw new Error("payment insert returned no row");
  return row;
}

export async function findPayment(executor: DbExecutor, id: string): Promise<PaymentRow | null> {
  const [row] = await executor.select().from(paymentRecord).where(eq(paymentRecord.id, id)).limit(1);
  return row ?? null;
}

export async function lockPayment(tx: DbExecutor, id: string): Promise<PaymentRow | null> {
  const [row] = await tx.select().from(paymentRecord).where(eq(paymentRecord.id, id)).for("update").limit(1);
  return row ?? null;
}

export async function updatePaymentRow(tx: DbExecutor, id: string, expectedVersion: number, patch: PaymentPatch): Promise<PaymentRow | null> {
  const [row] = await tx
    .update(paymentRecord)
    .set({ ...patch, version: sql`${paymentRecord.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(paymentRecord.id, id), eq(paymentRecord.version, expectedVersion)))
    .returning();
  return row ?? null;
}

export async function paymentsOf(executor: DbExecutor, invoiceId: string): Promise<PaymentRow[]> {
  return executor.select().from(paymentRecord).where(eq(paymentRecord.invoiceId, invoiceId)).orderBy(asc(paymentRecord.createdAt), asc(paymentRecord.id));
}

export async function insertAdjustment(tx: DbExecutor, values: typeof paymentAdjustment.$inferInsert): Promise<AdjustmentRow> {
  const [row] = await tx.insert(paymentAdjustment).values(values).returning();
  if (!row) throw new Error("adjustment insert returned no row");
  return row;
}

export async function adjustmentsOf(executor: DbExecutor, invoiceId: string): Promise<AdjustmentRow[]> {
  return executor.select().from(paymentAdjustment).where(eq(paymentAdjustment.invoiceId, invoiceId)).orderBy(asc(paymentAdjustment.createdAt), asc(paymentAdjustment.id));
}

export type InvoiceSums = { verified: bigint; adjusted: bigint; awaiting: number };

/** Verified payments, adjustments and the count of payments awaiting verification, per invoice. Sums are read as text and parsed as bigint. */
export async function sumsOf(executor: DbExecutor, invoiceIds: string[]): Promise<Map<string, InvoiceSums>> {
  const out = new Map<string, InvoiceSums>(invoiceIds.map((id) => [id, { verified: 0n, adjusted: 0n, awaiting: 0 }]));
  if (invoiceIds.length === 0) return out;
  const pay = await executor
    .select({
      invoiceId: paymentRecord.invoiceId,
      verified: sql<string>`coalesce(sum(${paymentRecord.amountPesewas}) filter (where ${paymentRecord.state} = 'VERIFIED'), 0)::text`,
      awaiting: sql<number>`(count(*) filter (where ${paymentRecord.state} = 'REPORTED'))::int`,
    })
    .from(paymentRecord)
    .where(inArray(paymentRecord.invoiceId, invoiceIds))
    .groupBy(paymentRecord.invoiceId);
  for (const r of pay) {
    const s = out.get(r.invoiceId)!;
    s.verified = BigInt(r.verified);
    s.awaiting = r.awaiting;
  }
  const adj = await executor
    .select({ invoiceId: paymentAdjustment.invoiceId, adjusted: sql<string>`coalesce(sum(${paymentAdjustment.amountPesewas}), 0)::text` })
    .from(paymentAdjustment)
    .where(inArray(paymentAdjustment.invoiceId, invoiceIds))
    .groupBy(paymentAdjustment.invoiceId);
  for (const r of adj) out.get(r.invoiceId)!.adjusted = BigInt(r.adjusted);
  return out;
}
