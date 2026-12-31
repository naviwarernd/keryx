import { publicSettings } from "../../../src/db/schema";
import * as quotes from "../../../src/modules/quotes/service";
import * as res from "../../../src/modules/reservations/service";
import type { TestDatabase } from "./database";
import { createEligiblePlacement } from "./commercial";

/** Builds a confirmed booking with its invoice through the real quote, hold and confirm services. Synthetic arithmetic amounts only. */
export const NOW = new Date("2030-06-01T12:00:00Z");
export const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const deps = { now: NOW, photoExists: async () => true };
let seq = 1000;

export type Amounts = { media: number; production: number; discount: number; tax: number };
/** Line total = media + production - discount + tax. Default 1000 + 100 - 50 + 20 = 1070. */
export const DEFAULT_AMOUNTS: Amounts = { media: 1000, production: 100, discount: 50, tax: 20 };

export async function confirmedBooking(database: TestDatabase, adminId: string, orgId: string, amounts: Amounts = DEFAULT_AMOUNTS, line: Record<string, unknown> = {}) {
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
  const db = database.db as never;
  const ctx = { userId: adminId };
  const p = await createEligiblePlacement(database, adminId, "WALL", deps, ++seq);
  const lines = [
    {
      placementId: p.placementId,
      format: "WALL",
      startDate: "2031-01-01",
      endDate: "2031-01-08",
      quantity: 1,
      unitRatePesewas: amounts.media,
      mediaPesewas: amounts.media,
      productionPesewas: amounts.production,
      discountPesewas: amounts.discount,
      taxPesewas: amounts.tax,
      taxLabel: "SYNTHETIC levy",
      ...line,
    },
  ];
  const d = await quotes.createQuote(db, ctx, { organizationId: orgId, validUntil: "2030-07-01T00:00:00Z", lines }, "req_test", { now: NOW });
  const sent = await quotes.sendQuote(db, ctx, d.quote.id, { expectedVersion: d.quote.version }, "req_test", { now: NOW });
  const held = await res.holdQuote(db, ctx, sent.quote.id, { expectedVersion: sent.quote.version }, {}, { now: NOW });
  const done = await res.confirmQuote(
    db,
    ctx,
    sent.quote.id,
    { expectedVersion: held.data.quote.version, termsVersion: "terms-test-1", contractRef: "SYNTHETIC-PROOF-1", acceptanceReceivedAt: at(30).toISOString() },
    {},
    { now: at(60) },
  );
  return { placementId: p.placementId, quoteId: sent.quote.id, booking: done.data.booking, invoice: done.data.invoice, total: BigInt(done.data.invoice.totalPesewas) };
}

let n = 0;
/** A payment report body. The reference is unique per call unless given. */
export const paymentBody = (amountPesewas: number | string, extra: Record<string, unknown> = {}) => ({
  method: "MOMO",
  provider: "SYNTHETIC-NET",
  reference: `SYN-REF-${Date.now()}-${++n}`,
  amountPesewas,
  currency: "GHS",
  reportedAt: new Date(Date.now() - 60_000).toISOString(),
  ...extra,
});
export const verifyBody = (version: number, extra: Record<string, unknown> = {}) => ({ expectedVersion: version, confirmClearedFunds: true, clearanceRef: "SYNTHETIC-STATEMENT-LINE-7", ...extra });
