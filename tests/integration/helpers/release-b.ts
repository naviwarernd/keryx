import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { insertPlacement, insertSite, insertStaff } from "./fixtures";

/** Synthetic Release B rows written with raw SQL. Nothing here is real customer or price data. */

const rand = () => randomBytes(5).toString("hex");

export async function insertOrganization(pool: Pool, overrides: Record<string, unknown> = {}): Promise<string> {
  const row = { display_name: `SYNTHETIC Org ${rand()}`, ...overrides };
  const keys = Object.keys(row);
  const r = await pool.query<{ id: string }>(`INSERT INTO organization (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(row));
  return r.rows[0]!.id;
}

export async function insertUser(pool: Pool): Promise<string> {
  const id = `u_${rand()}`;
  await pool.query(`INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, 'SYNTHETIC User', $2, true)`, [id, `${id}@example.test`]);
  return id;
}

/** Generic insert returning the id. */
export async function insertRow(pool: Pool, table: string, row: Record<string, unknown>): Promise<string> {
  const keys = Object.keys(row);
  const r = await pool.query<{ id: string }>(`INSERT INTO ${table} (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, Object.values(row));
  return r.rows[0]!.id;
}

export interface QuoteFixture {
  staffId: string;
  orgId: string;
  siteId: string;
  placementId: string;
  quoteId: string;
  quoteLineId: string;
}

export const LINE_AMOUNTS = { unit_rate_pesewas: 1000, media_pesewas: 1000, production_pesewas: 0, discount_pesewas: 0, tax_pesewas: 0, amount_pesewas: 1000 };

export async function insertQuote(pool: Pool, overrides: Record<string, unknown> = {}): Promise<{ quoteId: string; reference: string }> {
  const row = {
    organization_id: overrides.organization_id,
    reference: `Q-${rand()}`,
    created_by: overrides.created_by,
    subtotal_pesewas: 1000,
    tax_pesewas: 0,
    total_pesewas: 1000,
    ...overrides,
  };
  const quoteId = await insertRow(pool, "quote", row);
  return { quoteId, reference: row.reference as string };
}

export async function insertQuoteLine(pool: Pool, quoteId: string, placementId: string | null, overrides: Record<string, unknown> = {}): Promise<string> {
  return insertRow(pool, "quote_line", {
    quote_id: quoteId,
    placement_id: placementId,
    format: "WALL",
    start_date: "2031-01-01",
    end_date: "2031-01-08",
    quantity: 1,
    ...LINE_AMOUNTS,
    scope_snapshot: JSON.stringify({ note: "SYNTHETIC" }),
    ...overrides,
  });
}

/** Org, staff, site, placement and a DRAFT quote with one line. */
export async function insertQuoteFixture(pool: Pool, placementOverrides: Record<string, unknown> = {}): Promise<QuoteFixture> {
  const staffId = await insertStaff(pool);
  const orgId = await insertOrganization(pool);
  const siteId = await insertSite(pool);
  const placementId = await insertPlacement(pool, siteId, placementOverrides);
  const { quoteId } = await insertQuote(pool, { organization_id: orgId, created_by: staffId });
  const quoteLineId = await insertQuoteLine(pool, quoteId, placementId);
  return { staffId, orgId, siteId, placementId, quoteId, quoteLineId };
}

export async function acceptQuote(pool: Pool, f: Pick<QuoteFixture, "quoteId" | "staffId">): Promise<void> {
  await pool.query(`UPDATE quote SET status = 'SENT', sent_at = now(), valid_until = now() + interval '7 days' WHERE id = $1 AND status = 'DRAFT'`, [f.quoteId]);
  await pool.query(
    `UPDATE quote SET status = 'ACCEPTED', accepted_at = now(), accepted_by = $2, terms_version = 'terms-test', contract_ref = 'SYNTHETIC-PROOF' WHERE id = $1`,
    [f.quoteId, f.staffId],
  );
}

export interface BookingFixture extends QuoteFixture {
  bookingId: string;
  bookingLineId: string;
}

/** Accepted quote, booking and booking line. */
export async function insertBookingFixture(pool: Pool, placementOverrides: Record<string, unknown> = {}): Promise<BookingFixture> {
  const f = await insertQuoteFixture(pool, placementOverrides);
  await acceptQuote(pool, f);
  const bookingId = await insertRow(pool, "booking", {
    quote_id: f.quoteId,
    organization_id: f.orgId,
    reference: `B-${rand()}`,
    start_date: "2031-01-01",
    end_date: "2031-01-08",
    created_by: f.staffId,
  });
  const bookingLineId = await insertRow(pool, "booking_line", {
    booking_id: bookingId,
    quote_line_id: f.quoteLineId,
    placement_id: f.placementId,
    start_date: "2031-01-01",
    end_date: "2031-01-08",
    booked_quantity: 1,
    ...LINE_AMOUNTS,
    schedule_snapshot: JSON.stringify({ note: "SYNTHETIC" }),
  });
  return { ...f, bookingId, bookingLineId };
}

export async function insertFileAsset(pool: Pool, createdBy: string, overrides: Record<string, unknown> = {}): Promise<string> {
  return insertRow(pool, "file_asset", {
    category: "CREATIVE",
    storage_key: `k/${rand()}${rand()}`,
    mime: "image/png",
    size_bytes: 1024,
    created_by: createdBy,
    ...overrides,
  });
}

export const SHA = "a".repeat(64);

export async function insertUnit(pool: Pool, placementId: string, unitKey: string, overrides: Record<string, unknown> = {}): Promise<string> {
  return insertRow(pool, "inventory_unit", { placement_id: placementId, unit_key: unitKey, sellable: !unitKey.startsWith("HOST-"), ...overrides });
}

/** A HELD reservation needs an owning quote line and an expiry. */
export async function insertHold(pool: Pool, unitId: string, quoteLineId: string, start: string, end: string): Promise<string> {
  return insertRow(pool, "reservation", {
    inventory_unit_id: unitId,
    quote_line_id: quoteLineId,
    start_date: start,
    end_date: end,
    state: "HELD",
    hold_expires_at: "2099-01-01T00:00:00Z",
  });
}

/** Walks a CONFIRMED booking to LIVE with the records the state machine triggers need (SYNTHETIC rows, written directly). */
export async function makeBookingLive(pool: Pool, f: Pick<BookingFixture, "bookingId" | "staffId">, activatedAt = "2031-01-01T08:00:00Z"): Promise<void> {
  await insertRow(pool, "booking_schedule", { booking_id: f.bookingId, operating_window: "SYNTHETIC 08:00-18:00", device_reference: "SYNTH-DEVICE-1", recorded_by: f.staffId });
  await pool.query(`UPDATE booking SET status = 'SCHEDULED' WHERE id = $1`, [f.bookingId]);
  await insertRow(pool, "booking_activation", { booking_id: f.bookingId, activated_at: activatedAt, confirmed_by: f.staffId, evidence_note: "SYNTHETIC activation" });
  await pool.query(`UPDATE booking SET status = 'LIVE' WHERE id = $1`, [f.bookingId]);
}

/** An APPROVED, VERIFIED creative version for the booking (SYNTHETIC bytes are never stored; only the rows exist). */
export async function insertApprovedVersion(pool: Pool, f: Pick<BookingFixture, "bookingId" | "staffId">, versionNo = 1, decisionAt = "2030-12-20T09:00:00Z"): Promise<string> {
  const assetId = await insertFileAsset(pool, f.staffId, { status: "VERIFIED", sha256: SHA, verified_at: decisionAt, scan_status: "CLEAN", scanned_at: decisionAt, booking_id: f.bookingId });
  return insertRow(pool, "creative_version", { booking_id: f.bookingId, version_no: versionNo, file_asset_id: assetId, sha256: SHA, mime: "image/png", width_px: 10, height_px: 10, status: "APPROVED", uploaded_by: f.staffId, decision_by: f.staffId, decision_at: decisionAt, rights_ack_at: decisionAt });
}
