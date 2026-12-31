import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { insertPlacement, insertSite } from "./fixtures";
import { insertOrganization, insertRow } from "./release-b";

/** Synthetic B10 fixtures written with raw SQL. Every amount is an arithmetic test value, never a price or a host share. */
const rand = () => randomBytes(4).toString("hex");

export type LineSpec = { placementId: string; format?: "WALL" | "SCREEN"; media: number; production?: number; discount?: number; tax?: number; rationale?: string | null };

/** Accepted quote, booking, booking lines and one ISSUED invoice whose total equals the quote total. */
export async function statementBooking(pool: Pool, f: { staffId: string; orgId?: string }, lines: LineSpec[]) {
  const orgId = f.orgId ?? (await insertOrganization(pool));
  const amounts = lines.map((l) => {
    const production = l.production ?? 0;
    const discount = l.discount ?? 0;
    const tax = l.tax ?? 0;
    return { media: l.media, production, discount, tax, amount: l.media + production - discount + tax };
  });
  const total = amounts.reduce((a, x) => a + x.amount, 0);
  const tax = amounts.reduce((a, x) => a + x.tax, 0);
  const quoteId = await insertRow(pool, "quote", { organization_id: orgId, reference: `Q-${rand()}`, created_by: f.staffId, subtotal_pesewas: total - tax, tax_pesewas: tax, total_pesewas: total });
  const quoteLineIds: string[] = [];
  for (const [i, l] of lines.entries()) {
    const a = amounts[i]!;
    quoteLineIds.push(
      await insertRow(pool, "quote_line", {
        quote_id: quoteId,
        placement_id: l.placementId,
        format: l.format ?? "SCREEN",
        start_date: "2024-03-01",
        end_date: "2024-03-08",
        quantity: 1,
        unit_rate_pesewas: a.media,
        media_pesewas: a.media,
        production_pesewas: a.production,
        discount_pesewas: a.discount,
        tax_pesewas: a.tax,
        amount_pesewas: a.amount,
        scope_snapshot: JSON.stringify({ note: "SYNTHETIC" }),
        allocation_rationale: l.rationale === undefined ? "SYNTHETIC pro rata by line amount" : l.rationale,
      }),
    );
  }
  await pool.query(`UPDATE quote SET status = 'SENT', sent_at = now(), valid_until = now() + interval '7 days' WHERE id = $1`, [quoteId]);
  await pool.query(`UPDATE quote SET status = 'ACCEPTED', accepted_at = now(), accepted_by = $2, terms_version = 'terms-test', contract_ref = 'SYNTHETIC-PROOF' WHERE id = $1`, [quoteId, f.staffId]);
  const bookingId = await insertRow(pool, "booking", { quote_id: quoteId, organization_id: orgId, reference: `B-${rand().toUpperCase()}`, start_date: "2024-03-01", end_date: "2024-03-08", created_by: f.staffId });
  const bookingLineIds: string[] = [];
  for (const [i, l] of lines.entries()) {
    const a = amounts[i]!;
    bookingLineIds.push(
      await insertRow(pool, "booking_line", {
        booking_id: bookingId,
        quote_line_id: quoteLineIds[i],
        placement_id: l.placementId,
        start_date: "2024-03-01",
        end_date: "2024-03-08",
        booked_quantity: 1,
        unit_rate_pesewas: a.media,
        media_pesewas: a.media,
        production_pesewas: a.production,
        discount_pesewas: a.discount,
        tax_pesewas: a.tax,
        amount_pesewas: a.amount,
        schedule_snapshot: JSON.stringify({ note: "SYNTHETIC" }),
      }),
    );
  }
  const invoiceId = await insertRow(pool, "invoice", {
    booking_id: bookingId,
    reference: `INV-${rand()}`,
    terms_snapshot: "{}",
    tax_snapshot: "{}",
    subtotal_pesewas: total - tax,
    tax_pesewas: tax,
    total_pesewas: total,
    issued_by: f.staffId,
  });
  return { orgId, quoteId, bookingId, invoiceId, quoteLineIds, bookingLineIds, total };
}

let n = 0;
/** A VERIFIED payment with an explicit verified date (cleared funds evidence is a synthetic label). */
export async function verifiedPayment(pool: Pool, invoiceId: string, staffId: string, amount: number, verifiedAt: string, reference = `SYNREF${rand().toUpperCase()}${++n}`): Promise<string> {
  const id = await insertRow(pool, "payment_record", { invoice_id: invoiceId, method: "BANK", provider: "SYNTHETIC-BANK", reference, normalized_reference: reference.toUpperCase(), amount_pesewas: amount, reported_at: verifiedAt });
  await pool.query(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = $3, clearance_ref = 'SYNTHETIC-EVIDENCE', version = version + 1 WHERE id = $1`, [id, staffId, verifiedAt]);
  return id;
}

export async function reportedPayment(pool: Pool, invoiceId: string, amount: number): Promise<string> {
  const reference = `SYNREP${rand().toUpperCase()}${++n}`;
  return insertRow(pool, "payment_record", { invoice_id: invoiceId, method: "MOMO", provider: "SYNTHETIC-NET", reference, normalized_reference: reference, amount_pesewas: amount, reported_at: "2024-03-10T09:00:00Z" });
}

export async function refund(pool: Pool, invoiceId: string, paymentId: string, staffId: string, amount: number, createdAt: string, kind: "REFUND" | "CREDIT" = "REFUND"): Promise<string> {
  return insertRow(pool, "payment_adjustment", { invoice_id: invoiceId, payment_record_id: paymentId, kind, amount_pesewas: amount, reason: "SYNTHETIC reason", recorded_by: staffId, created_at: createdAt });
}

export type SiteFixture = { siteId: string; screenId: string; wallId: string };

/** A site with one SCREEN and one WALL placement. */
export async function statementSite(pool: Pool): Promise<SiteFixture> {
  const siteId = await insertSite(pool);
  const screenId = await insertPlacement(pool, siteId, { format: "SCREEN", resolution_width_px: 1920, resolution_height_px: 1080, orientation: "LANDSCAPE", operating_hours_spec: JSON.stringify({ summary: "SYNTHETIC" }) });
  const wallId = await insertPlacement(pool, siteId, { format: "WALL", width_mm: 3000, height_mm: 2000 });
  return { siteId, screenId, wallId };
}
