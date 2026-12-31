import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/db/migrate";
import { migrationsPrefix, rowCounts } from "../../src/db/rehearsal";
import { createEmptyDatabase, createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { expectPgError, insertLead, insertPlacement, insertSite, insertStaff, PG } from "./helpers/fixtures";
import {
  acceptQuote,
  insertBookingFixture,
  insertFileAsset,
  insertOrganization,
  insertQuote,
  insertQuoteFixture,
  insertQuoteLine,
  insertRow,
  insertUser,
  LINE_AMOUNTS,
  SHA,
} from "./helpers/release-b";

let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);

describe("upgrade from the v0.11.0 schema (migrations 0000 and 0001)", () => {
  it("preserves existing synthetic Release A rows and adds empty Release B tables", async () => {
    const scratch = await createEmptyDatabase();
    const prefix = migrationsPrefix(2);
    try {
      await runMigrations(scratch.url, prefix.folder);
      const staffId = await insertStaff(scratch.pool);
      const lead = await insertLead(scratch.pool);
      const siteId = await insertSite(scratch.pool);
      const placementId = await insertPlacement(scratch.pool, siteId);
      await scratch.pool.query(`INSERT INTO lead_note (lead_id, author_staff_id, body) VALUES ($1, $2, 'SYNTHETIC note')`, [lead.id, staffId]);
      const before = await rowCounts(scratch.pool);

      await runMigrations(scratch.url);
      const after = await rowCounts(scratch.pool);
      for (const [table, count] of Object.entries(before)) expect(after[table], table).toBe(count);
      expect(after.organization).toBe(0);
      expect(after.reservation).toBe(0);
      expect((await scratch.pool.query(`SELECT reference FROM lead WHERE id = $1`, [lead.id])).rows[0].reference).toBe(lead.reference);
      expect((await scratch.pool.query(`SELECT id FROM placement WHERE id = $1`, [placementId])).rowCount).toBe(1);

      // The upgraded database accepts Release B rows that reference the preserved A rows.
      const orgId = await insertOrganization(scratch.pool);
      const { quoteId } = await insertQuote(scratch.pool, { organization_id: orgId, created_by: staffId, lead_id: lead.id });
      await insertQuoteLine(scratch.pool, quoteId, placementId);
      // Release A behavior is unchanged.
      await expectPgError(scratch.pool.query(`UPDATE lead SET reference = 'KX-ZZZZZZZZ' WHERE id = $1`, [lead.id]), PG.integrity);
      await expectPgError(scratch.pool.query(`DELETE FROM lead_note`), PG.integrity);
    } finally {
      prefix.cleanup();
      await scratch.drop();
    }
  });
});

describe("tenancy tables", () => {
  it("membership is unique per organization and user, with role and status checks", async () => {
    const orgId = await insertOrganization(database.pool);
    const userId = await insertUser(database.pool);
    await insertRow(database.pool, "membership", { organization_id: orgId, user_id: userId, role: "ADVERTISER_ADMIN" });
    await expectPgError(insertRow(database.pool, "membership", { organization_id: orgId, user_id: userId, role: "ADVERTISER_VIEWER" }), PG.unique, "membership_org_user_key");
    const other = await insertUser(database.pool);
    await expectPgError(insertRow(database.pool, "membership", { organization_id: orgId, user_id: other, role: "OWNER" }), PG.check, "membership_role_check");
    await expectPgError(insertRow(database.pool, "membership", { organization_id: orgId, user_id: other, role: "ADVERTISER_VIEWER", status: "PENDING" }), PG.check, "membership_status_check");
    // The same user may belong to another organization.
    await insertRow(database.pool, "membership", { organization_id: await insertOrganization(database.pool), user_id: userId, role: "ADVERTISER_VIEWER" });
  });

  it("invitation enforces a unique nonce hash, lower-case email, expiry after creation and consumption pairs", async () => {
    const orgId = await insertOrganization(database.pool);
    const staffId = await insertStaff(database.pool);
    const base = () => ({ organization_id: orgId, intended_verified_email: "invitee@example.test", nonce_hash: "h".repeat(40), expires_at: new Date(Date.now() + 3_600_000).toISOString(), invited_by: staffId });
    await insertRow(database.pool, "invitation", base());
    await expectPgError(insertRow(database.pool, "invitation", base()), PG.unique, "invitation_nonce_hash_key");
    await expectPgError(insertRow(database.pool, "invitation", { ...base(), nonce_hash: "i".repeat(40), intended_verified_email: "Invitee@Example.test" }), PG.check, "invitation_email_check");
    await expectPgError(insertRow(database.pool, "invitation", { ...base(), nonce_hash: "j".repeat(40), expires_at: new Date(Date.now() - 3_600_000).toISOString() }), PG.check, "invitation_expiry_check");
    await expectPgError(insertRow(database.pool, "invitation", { ...base(), nonce_hash: "short" }), PG.check, "invitation_nonce_hash_check");
    await expectPgError(insertRow(database.pool, "invitation", { ...base(), nonce_hash: "k".repeat(40), consumed_at: new Date().toISOString() }), PG.check, "invitation_consumed_pair_check");
    const userId = await insertUser(database.pool);
    await insertRow(database.pool, "invitation", { ...base(), nonce_hash: "l".repeat(40), consumed_at: new Date().toISOString(), consumed_by: userId });
  });

  it("organization checks and FK restrict (an organization with members cannot be deleted)", async () => {
    await expectPgError(insertOrganization(database.pool, { display_name: "   " }), PG.check, "organization_display_name_check");
    await expectPgError(insertOrganization(database.pool, { lifecycle: "DELETED" }), PG.check, "organization_lifecycle_check");
    const orgId = await insertOrganization(database.pool);
    await insertRow(database.pool, "membership", { organization_id: orgId, user_id: await insertUser(database.pool), role: "ADVERTISER_VIEWER" });
    await expectPgError(q(`DELETE FROM organization WHERE id = $1`, [orgId]), PG.restrict, "membership_organization_id_organization_id_fk");
    const staffUser = await insertUser(database.pool);
    await expectPgError(insertOrganization(database.pool, { owner_verified_by: staffUser }), PG.foreignKey);
  });
});

describe("quote and quote_line", () => {
  it("quote reference is unique and amounts must add up", async () => {
    const f = await insertQuoteFixture(database.pool);
    const { reference } = await insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId });
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, reference }), PG.unique, "quote_reference_key");
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, total_pesewas: 999 }), PG.check, "quote_amounts_check");
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, subtotal_pesewas: -1, total_pesewas: -1 }), PG.check, "quote_amounts_check");
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, currency: "USD" }), PG.check, "quote_currency_check");
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, status: "BOOKED" }), PG.check, "quote_status_check");
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, status: "SENT" }), PG.check, "quote_sent_validity_check");
    await expectPgError(insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, revision: 2 }), PG.check, "quote_revision_check");
    const amended = await insertQuote(database.pool, { organization_id: f.orgId, created_by: f.staffId, revision: 2, supersedes_quote_id: f.quoteId });
    expect(amended.quoteId).toBeTruthy();
  });

  it("ACCEPTED needs written proof fields, and only an accepted row has acceptance fields", async () => {
    const f = await insertQuoteFixture(database.pool);
    await q(`UPDATE quote SET status = 'SENT', sent_at = now(), valid_until = now() + interval '1 day' WHERE id = $1`, [f.quoteId]);
    await expectPgError(q(`UPDATE quote SET status = 'ACCEPTED' WHERE id = $1`, [f.quoteId]), PG.check, "quote_accepted_check");
    await expectPgError(q(`UPDATE quote SET accepted_at = now() WHERE id = $1`, [f.quoteId]), PG.check, "quote_accepted_check");
    await expectPgError(
      q(`UPDATE quote SET status = 'ACCEPTED', accepted_at = now(), accepted_by = $2 WHERE id = $1`, [f.quoteId, f.staffId]),
      PG.check,
      "quote_accepted_check",
    );
    await acceptQuote(database.pool, f);
  });

  it("an accepted quote and its lines are frozen, but version and updated_at can still move", async () => {
    const f = await insertQuoteFixture(database.pool);
    // Lines of a draft quote can change freely.
    await q(`UPDATE quote_line SET quantity = 2 WHERE id = $1`, [f.quoteLineId]);
    await acceptQuote(database.pool, f);
    await expectPgError(q(`UPDATE quote SET subtotal_pesewas = 5, total_pesewas = 5 WHERE id = $1`, [f.quoteId]), PG.integrity);
    await expectPgError(q(`UPDATE quote SET status = 'WITHDRAWN' WHERE id = $1`, [f.quoteId]), PG.integrity);
    await expectPgError(q(`UPDATE quote SET contract_ref = 'changed' WHERE id = $1`, [f.quoteId]), PG.integrity);
    await expectPgError(q(`DELETE FROM quote WHERE id = $1`, [f.quoteId]), PG.integrity);
    await expectPgError(q(`UPDATE quote_line SET quantity = 3 WHERE id = $1`, [f.quoteLineId]), PG.integrity);
    await expectPgError(q(`DELETE FROM quote_line WHERE id = $1`, [f.quoteLineId]), PG.integrity);
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId), PG.integrity);
    await q(`UPDATE quote SET version = version + 1, updated_at = now() WHERE id = $1`, [f.quoteId]);
  });

  it("quote_line checks: range, quantity, amount identity, currency and FK restrict", async () => {
    const f = await insertQuoteFixture(database.pool);
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId, { end_date: "2031-01-01" }), PG.check, "quote_line_range_check");
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId, { quantity: 0 }), PG.check, "quote_line_quantity_check");
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId, { amount_pesewas: 1001 }), PG.check, "quote_line_amounts_check");
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId, { discount_pesewas: -5, amount_pesewas: 1005 }), PG.check, "quote_line_amounts_check");
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId, { currency: "USD" }), PG.check, "quote_line_currency_check");
    await expectPgError(insertQuoteLine(database.pool, f.quoteId, f.placementId, { format: "BILLBOARD" }), PG.check, "quote_line_format_check");
    await insertQuoteLine(database.pool, f.quoteId, f.placementId, { production_pesewas: 200, discount_pesewas: 100, tax_pesewas: 50, amount_pesewas: 1150 });
    // A conditional prospect line may have no placement.
    await insertQuoteLine(database.pool, f.quoteId, null);
    await expectPgError(q(`DELETE FROM placement WHERE id = $1`, [f.placementId]), PG.restrict, "quote_line_placement_id_placement_id_fk");
    await expectPgError(q(`DELETE FROM organization WHERE id = $1`, [f.orgId]), PG.restrict, "quote_organization_id_organization_id_fk");
  });
});

describe("booking and booking_line", () => {
  it("a booking needs an accepted, non-conditional quote of the same organization", async () => {
    const draft = await insertQuoteFixture(database.pool);
    const row = (f: { quoteId: string; orgId: string; staffId: string }, extra: Record<string, unknown> = {}) => ({
      quote_id: f.quoteId,
      organization_id: f.orgId,
      reference: `B-${Math.random().toString(36).slice(2, 10)}`,
      start_date: "2031-01-01",
      end_date: "2031-01-08",
      created_by: f.staffId,
      ...extra,
    });
    await expectPgError(insertRow(database.pool, "booking", row(draft)), PG.integrity);

    const conditional = await insertQuoteFixture(database.pool);
    await q(`UPDATE quote SET conditional = true WHERE id = $1`, [conditional.quoteId]);
    await acceptQuote(database.pool, conditional);
    await expectPgError(insertRow(database.pool, "booking", row(conditional)), PG.integrity);

    const accepted = await insertQuoteFixture(database.pool);
    await acceptQuote(database.pool, accepted);
    const otherOrg = await insertOrganization(database.pool);
    await expectPgError(insertRow(database.pool, "booking", row(accepted, { organization_id: otherOrg })), PG.integrity);
    await insertRow(database.pool, "booking", row(accepted));
  });

  it("one booking per quote and unique booking references", async () => {
    const b = await insertBookingFixture(database.pool);
    const again = { quote_id: b.quoteId, organization_id: b.orgId, reference: "B-OTHER-REF-1", start_date: "2031-01-01", end_date: "2031-01-08", created_by: b.staffId };
    await expectPgError(insertRow(database.pool, "booking", again), PG.unique, "booking_quote_key");
    const second = await insertQuoteFixture(database.pool);
    await acceptQuote(database.pool, second);
    const ref = (await q(`SELECT reference FROM booking WHERE id = $1`, [b.bookingId])).rows[0].reference;
    await expectPgError(insertRow(database.pool, "booking", { ...again, quote_id: second.quoteId, organization_id: second.orgId, created_by: second.staffId, reference: ref }), PG.unique, "booking_reference_key");
  });

  it("concurrent confirmation of the same quote creates exactly one booking", async () => {
    const f = await insertQuoteFixture(database.pool);
    await acceptQuote(database.pool, f);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        q(`INSERT INTO booking (quote_id, organization_id, reference, start_date, end_date, created_by) VALUES ($1, $2, $3, '2031-01-01', '2031-01-08', $4)`, [f.quoteId, f.orgId, `B-C-${i}-${Math.random().toString(36).slice(2, 8)}`, f.staffId]).then(
          () => "succeeded",
          (e: { code?: string }) => e.code ?? "unknown",
        ),
      ),
    );
    expect(results.filter((r) => r === "succeeded")).toHaveLength(1);
    expect(results.filter((r) => r === PG.unique)).toHaveLength(4);
  });

  it("booking cancellation needs a reason and times; identity and dates are immutable; delete is rejected", async () => {
    const b = await insertBookingFixture(database.pool);
    await expectPgError(q(`UPDATE booking SET status = 'CANCELLED' WHERE id = $1`, [b.bookingId]), PG.check, "booking_cancellation_check");
    await expectPgError(q(`UPDATE booking SET reference = 'B-CHANGED' WHERE id = $1`, [b.bookingId]), PG.integrity);
    await expectPgError(q(`UPDATE booking SET start_date = '2031-01-02' WHERE id = $1`, [b.bookingId]), PG.integrity);
    await expectPgError(q(`DELETE FROM booking WHERE id = $1`, [b.bookingId]), PG.integrity);
    await expectPgError(q(`UPDATE booking SET status = 'DONE' WHERE id = $1`, [b.bookingId]), PG.check, "booking_status_check");
    // B5 (migration 0007): a schedule readiness record is needed before SCHEDULED, a cancellation record before CANCELLED.
    await expectPgError(q(`UPDATE booking SET status = 'SCHEDULED', version = version + 1, updated_at = now() WHERE id = $1`, [b.bookingId]), PG.integrity);
    await insertRow(database.pool, "booking_schedule", { booking_id: b.bookingId, operating_window: "SYNTHETIC window", device_reference: "SYNTHETIC device", recorded_by: b.staffId });
    await q(`UPDATE booking SET status = 'SCHEDULED', version = version + 1, updated_at = now() WHERE id = $1`, [b.bookingId]);
    await expectPgError(q(`UPDATE booking SET status = 'CANCELLED', cancelled_at = now(), cancellation_effective_at = now(), cancellation_reason = 'SYNTHETIC reason' WHERE id = $1`, [b.bookingId]), PG.integrity);
    await insertRow(database.pool, "booking_cancellation", { booking_id: b.bookingId, reason: "SYNTHETIC reason", financial_handling: "NO_REFUND_DUE", release_from: "2031-01-01", released_reservations: 0, kept_reservations: 0, cancelled_by: b.staffId });
    await q(`UPDATE booking SET status = 'CANCELLED', cancelled_at = now(), cancellation_effective_at = now(), cancellation_reason = 'SYNTHETIC reason' WHERE id = $1`, [b.bookingId]);
  });

  it("booking_line: unique quote line, snapshot guard, immutability except the approved creative pointer", async () => {
    const b = await insertBookingFixture(database.pool);
    const line = (extra: Record<string, unknown>) => ({
      booking_id: b.bookingId,
      quote_line_id: b.quoteLineId,
      placement_id: b.placementId,
      start_date: "2031-01-01",
      end_date: "2031-01-08",
      booked_quantity: 1,
      ...LINE_AMOUNTS,
      schedule_snapshot: JSON.stringify({}),
      ...extra,
    });
    await expectPgError(insertRow(database.pool, "booking_line", line({})), PG.unique, "booking_line_quote_line_key");
    // A line of a different quote cannot be snapshotted into this booking.
    const other = await insertQuoteFixture(database.pool);
    await expectPgError(insertRow(database.pool, "booking_line", line({ quote_line_id: other.quoteLineId })), PG.integrity);
    await expectPgError(q(`UPDATE booking_line SET booked_quantity = 2 WHERE id = $1`, [b.bookingLineId]), PG.integrity);
    await expectPgError(q(`UPDATE booking_line SET amount_pesewas = 1, media_pesewas = 1 WHERE id = $1`, [b.bookingLineId]), PG.integrity);
    await expectPgError(q(`DELETE FROM booking_line WHERE id = $1`, [b.bookingLineId]), PG.integrity);
    await expectPgError(insertRow(database.pool, "booking_line", line({ end_date: "2031-01-01" })), PG.check);
  });
});

describe("file_asset and creative_version", () => {
  it("file_asset storage key is unique and checks hold", async () => {
    const userId = await insertUser(database.pool);
    const key = `k/${Math.random().toString(36).slice(2)}`;
    await insertFileAsset(database.pool, userId, { storage_key: key });
    await expectPgError(insertFileAsset(database.pool, userId, { storage_key: key }), PG.unique, "file_asset_storage_key_key");
    await expectPgError(insertFileAsset(database.pool, userId, { size_bytes: 0 }), PG.check, "file_asset_size_check");
    await expectPgError(insertFileAsset(database.pool, userId, { sha256: "XYZ" }), PG.check, "file_asset_sha256_check");
    await expectPgError(insertFileAsset(database.pool, userId, { access: "SHARED" }), PG.check, "file_asset_access_check");
    await expectPgError(insertFileAsset(database.pool, userId, { status: "VERIFIED", scan_status: "CLEAN" }), PG.check, "file_asset_verified_check");
    const verified = { status: "VERIFIED", verified_at: new Date().toISOString(), sha256: SHA, organization_id: await insertOrganization(database.pool) };
    // B6 scan gate: a VERIFIED creative needs a CLEAN scan or an audited override with a reason.
    await expectPgError(insertFileAsset(database.pool, userId, verified), PG.check, "file_asset_scan_gate_check");
    await expectPgError(insertFileAsset(database.pool, userId, { ...verified, scan_status: "INFECTED" }), PG.check, "file_asset_scan_gate_check");
    await expectPgError(insertFileAsset(database.pool, userId, { scan_status: "MAYBE" }), PG.check, "file_asset_scan_status_check");
    await insertFileAsset(database.pool, userId, { ...verified, scan_status: "CLEAN", scanned_at: new Date().toISOString(), scan_engine: "test-eicar" });
  });

  it("a scan override needs staff, a time and a non-blank reason together", async () => {
    const userId = await insertUser(database.pool);
    const b = await insertBookingFixture(database.pool);
    const now = new Date().toISOString();
    const verified = { status: "VERIFIED", verified_at: now, sha256: SHA };
    await expectPgError(insertFileAsset(database.pool, userId, { scan_override_at: now }), PG.check, "file_asset_scan_override_check");
    await expectPgError(insertFileAsset(database.pool, userId, { scan_override_at: now, scan_override_by: b.staffId, scan_override_reason: "   " }), PG.check, "file_asset_scan_override_check");
    await insertFileAsset(database.pool, userId, { ...verified, scan_override_at: now, scan_override_by: b.staffId, scan_override_reason: "Founder-approved manual review, synthetic" });
  });

  it("version_no is unique per scope (booking, or booking line) and a line must belong to the booking", async () => {
    const b = await insertBookingFixture(database.pool);
    const userId = await insertUser(database.pool);
    const cv = async (extra: Record<string, unknown>) =>
      insertRow(database.pool, "creative_version", { booking_id: b.bookingId, version_no: 1, file_asset_id: await insertFileAsset(database.pool, userId), sha256: SHA, mime: "image/png", uploaded_by: userId, ...extra });
    await cv({});
    await expectPgError(cv({}), PG.unique, "creative_version_scope_key");
    // The same number is fine in the booking line scope, once.
    await cv({ booking_line_id: b.bookingLineId });
    await expectPgError(cv({ booking_line_id: b.bookingLineId }), PG.unique, "creative_version_scope_key");
    await cv({ version_no: 2 });
    // A line of another booking is rejected by the composite FK.
    const other = await insertBookingFixture(database.pool);
    await expectPgError(cv({ booking_line_id: other.bookingLineId, version_no: 9 }), PG.foreignKey, "creative_version_line_booking_fk");
    await expectPgError(cv({ version_no: 0 }), PG.check, "creative_version_no_check");
    await expectPgError(cv({ version_no: 5, sha256: "nothex" }), PG.check, "creative_version_sha256_check");
    await expectPgError(cv({ version_no: 6, width_px: 0 }), PG.check, "creative_version_dimensions_check");
    await expectPgError(cv({ version_no: 7, status: "APPROVED" }), PG.check);
    await expectPgError(cv({ version_no: 8, status: "REJECTED", decision_by: b.staffId, decision_at: new Date().toISOString() }), PG.check, "creative_version_rejection_check");
  });

  it("creative bytes are immutable; review fields and the approved pointer can change", async () => {
    const b = await insertBookingFixture(database.pool);
    const userId = await insertUser(database.pool);
    const fileId = await insertFileAsset(database.pool, userId);
    const id = await insertRow(database.pool, "creative_version", { booking_id: b.bookingId, booking_line_id: b.bookingLineId, version_no: 1, file_asset_id: fileId, sha256: SHA, mime: "image/png", uploaded_by: userId });
    await expectPgError(q(`UPDATE creative_version SET sha256 = $2 WHERE id = $1`, [id, "b".repeat(64)]), PG.integrity);
    await expectPgError(q(`UPDATE creative_version SET file_asset_id = $2 WHERE id = $1`, [id, await insertFileAsset(database.pool, userId)]), PG.integrity);
    await expectPgError(q(`UPDATE creative_version SET version_no = 4 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`DELETE FROM creative_version WHERE id = $1`, [id]), PG.integrity);
    await q(`UPDATE creative_version SET status = 'APPROVED', decision_by = $2, decision_at = now(), rights_ack_at = now(), version = version + 1 WHERE id = $1`, [id, b.staffId]);
    await q(`UPDATE booking_line SET current_approved_creative_id = $2 WHERE id = $1`, [b.bookingLineId, id]);
    await expectPgError(q(`DELETE FROM creative_version WHERE id = $1`, [id]), PG.integrity);
  });
});

describe("invoice and payment_record", () => {
  async function invoiceFor(b: { bookingId: string; staffId: string }, extra: Record<string, unknown> = {}) {
    return insertRow(database.pool, "invoice", {
      booking_id: b.bookingId,
      reference: `INV-${Math.random().toString(36).slice(2, 10)}`,
      terms_snapshot: JSON.stringify({ terms: "SYNTHETIC" }),
      tax_snapshot: JSON.stringify({ note: "SYNTHETIC" }),
      // Must repeat the accepted quote totals of the booking (fixture quote: 1000 + 0 = 1000), enforced by invoice_totals_match_quote.
      subtotal_pesewas: 1000,
      tax_pesewas: 0,
      total_pesewas: 1000,
      issued_by: b.staffId,
      ...extra,
    });
  }

  it("invoice reference is unique, totals add up and VOID needs a reason", async () => {
    const b = await insertBookingFixture(database.pool);
    await invoiceFor(b, { reference: "INV-FIXED-1" });
    await expectPgError(invoiceFor(b, { reference: "INV-FIXED-1" }), PG.unique, "invoice_reference_key");
    await expectPgError(invoiceFor(b, { total_pesewas: 1100 }), PG.check, "invoice_amounts_check");
    await expectPgError(invoiceFor(b, { subtotal_pesewas: -1, tax_pesewas: 1001, total_pesewas: 1000 }), PG.check, "invoice_amounts_check");
    await expectPgError(invoiceFor(b, { state: "VOID" }), PG.check, "invoice_void_check");
    await expectPgError(invoiceFor(b, { state: "PAID" }), PG.check, "invoice_state_check");
  });

  it("invoice amounts never change, void is final and invoices are not deleted", async () => {
    const b = await insertBookingFixture(database.pool);
    const id = await invoiceFor(b);
    await expectPgError(q(`UPDATE invoice SET subtotal_pesewas = 1, total_pesewas = 1 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE invoice SET reference = 'INV-X' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`DELETE FROM invoice WHERE id = $1`, [id]), PG.integrity);
    await q(`UPDATE invoice SET state = 'VOID', voided_at = now(), void_reason = 'SYNTHETIC issued in error', version = version + 1 WHERE id = $1`, [id]);
    await expectPgError(q(`UPDATE invoice SET state = 'ISSUED', voided_at = NULL, void_reason = NULL WHERE id = $1`, [id]), PG.integrity);
  });

  it("payment reference is unique per method and provider (normalized), and a rejected report frees it", async () => {
    const b = await insertBookingFixture(database.pool);
    const invoiceId = await invoiceFor(b);
    const pay = (extra: Record<string, unknown>) =>
      insertRow(database.pool, "payment_record", { invoice_id: invoiceId, method: "MOMO", provider: "SYNTHETIC-NET", reference: "ref-1", normalized_reference: "REF-1", amount_pesewas: 500, reported_at: new Date().toISOString(), ...extra });
    const first = await pay({});
    await expectPgError(pay({}), PG.unique, "payment_record_reference_key");
    await expectPgError(pay({ provider: " synthetic-net " }), PG.unique, "payment_record_reference_key");
    await pay({ provider: "OTHER-NET" });
    await pay({ method: "BANK" });
    // Reject the first report: the reference can be reported again.
    await q(`UPDATE payment_record SET state = 'REJECTED', decision_reason = 'SYNTHETIC mismatch' WHERE id = $1`, [first]);
    await pay({});
  });

  it("payment checks and immutability", async () => {
    const b = await insertBookingFixture(database.pool);
    const invoiceId = await invoiceFor(b);
    const base = { invoice_id: invoiceId, method: "BANK", provider: "SYNTHETIC-BANK", reference: "r1", normalized_reference: "R1", amount_pesewas: 500, reported_at: new Date().toISOString() };
    await expectPgError(insertRow(database.pool, "payment_record", { ...base, amount_pesewas: 0 }), PG.check, "payment_record_amount_check");
    await expectPgError(insertRow(database.pool, "payment_record", { ...base, method: "CARD" }), PG.check, "payment_record_method_check");
    await expectPgError(insertRow(database.pool, "payment_record", { ...base, normalized_reference: "r1" }), PG.check, "payment_record_reference_check");
    await expectPgError(insertRow(database.pool, "payment_record", { ...base, state: "VERIFIED", clearance_ref: "SYNTHETIC-EVIDENCE" }), PG.check, "payment_record_verified_check");
    await expectPgError(insertRow(database.pool, "payment_record", { ...base, state: "VERIFIED", verified_by: b.staffId, verified_at: new Date().toISOString() }), PG.check, "payment_record_clearance_check");
    await expectPgError(insertRow(database.pool, "payment_record", { ...base, state: "REJECTED" }), PG.check, "payment_record_reason_check");
    const id = await insertRow(database.pool, "payment_record", base);
    await expectPgError(q(`UPDATE payment_record SET amount_pesewas = 1 WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE payment_record SET normalized_reference = 'R2' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`DELETE FROM payment_record WHERE id = $1`, [id]), PG.integrity);
    await q(`UPDATE payment_record SET state = 'VERIFIED', verified_by = $2, verified_at = now(), clearance_ref = 'SYNTHETIC-EVIDENCE', version = version + 1 WHERE id = $1`, [id, b.staffId]);
    await expectPgError(q(`DELETE FROM invoice WHERE id = $1`, [invoiceId]), PG.integrity);
  });
});

describe("delivery_event, evidence and incident", () => {
  it("delivery_event is unique per source, device and external id, and enforces its checks", async () => {
    const b = await insertBookingFixture(database.pool);
    const ev = (extra: Record<string, unknown>) =>
      insertRow(database.pool, "delivery_event", {
        source_system: "SYNTHETIC-CMS",
        device_ref: "dev-1",
        external_event_id: "evt-1",
        placement_id: b.placementId,
        started_at: "2031-01-02T10:00:00Z",
        completed_at: "2031-01-02T10:00:10Z",
        duration_ms: 10_000,
        outcome: "COMPLETED",
        ingestion_batch_id: "batch-1",
        ...extra,
      });
    await ev({});
    await expectPgError(ev({}), PG.unique, "delivery_event_source_key");
    await ev({ device_ref: "dev-2" });
    await ev({ source_system: "OTHER-CMS" });
    await ev({ external_event_id: "evt-2", booking_line_id: b.bookingLineId });
    await expectPgError(ev({ external_event_id: "evt-3", completed_at: "2031-01-02T09:59:00Z" }), PG.check, "delivery_event_times_check");
    await expectPgError(ev({ external_event_id: "evt-4", duration_ms: -1 }), PG.check, "delivery_event_duration_check");
    await expectPgError(ev({ external_event_id: "evt-5", completed_at: null }), PG.check, "delivery_event_completed_check");
    await expectPgError(ev({ external_event_id: "evt-6", outcome: "WON" }), PG.check, "delivery_event_outcome_check");
    await expectPgError(ev({ external_event_id: "evt-7", device_ref: " " }), PG.check, "delivery_event_ids_check");
    await ev({ external_event_id: "evt-8", outcome: "FAILED", completed_at: null, duration_ms: null });
    await expectPgError(q(`DELETE FROM booking_line WHERE id = $1`, [b.bookingLineId]), PG.integrity);
  });

  it("evidence needs a review record once it leaves PENDING and one evidence row per file", async () => {
    const b = await insertBookingFixture(database.pool);
    const userId = await insertUser(database.pool);
    const fileId = await insertFileAsset(database.pool, userId, { category: "EVIDENCE" });
    const base = { booking_line_id: b.bookingLineId, file_asset_id: fileId, kind: "WALL_POSTED", captured_at: new Date().toISOString(), location_verification_method: "SYNTHETIC on-site photo", created_by: userId };
    await expectPgError(insertRow(database.pool, "evidence", { ...base, status: "APPROVED" }), PG.check, "evidence_reviewed_check");
    await expectPgError(insertRow(database.pool, "evidence", { ...base, kind: "DRONE" }), PG.check, "evidence_kind_check");
    await expectPgError(insertRow(database.pool, "evidence", { ...base, location_verification_method: " " }), PG.check, "evidence_method_check");
    await insertRow(database.pool, "evidence", base);
    await expectPgError(insertRow(database.pool, "evidence", base), PG.unique, "evidence_file_asset_key");
    await insertRow(database.pool, "evidence", { ...base, file_asset_id: await insertFileAsset(database.pool, userId), status: "APPROVED", reviewed_by: b.staffId, reviewed_at: new Date().toISOString() });
  });

  it("incident state, resolution time and decision checks", async () => {
    const b = await insertBookingFixture(database.pool);
    const base = { placement_id: b.placementId, cause: "SYNTHETIC power outage", created_by: b.staffId };
    await insertRow(database.pool, "incident", base);
    await expectPgError(insertRow(database.pool, "incident", { ...base, state: "RESOLVED" }), PG.check, "incident_resolved_check");
    await expectPgError(insertRow(database.pool, "incident", { ...base, resolved_at: new Date().toISOString() }), PG.check, "incident_resolved_check");
    await expectPgError(insertRow(database.pool, "incident", { ...base, cause: " " }), PG.check, "incident_cause_check");
    await expectPgError(insertRow(database.pool, "incident", { ...base, affected_from: "2031-01-02T00:00:00Z", affected_to: "2031-01-01T00:00:00Z" }), PG.check, "incident_affected_check");
    await expectPgError(insertRow(database.pool, "incident", { ...base, makegood_decision: "CREDIT" }), PG.check, "incident_decision_by_check");
    await insertRow(database.pool, "incident", { ...base, state: "RESOLVED", resolved_at: new Date(Date.now() + 1000).toISOString(), makegood_decision: "MAKEGOOD", decided_by: b.staffId });
  });
});

describe("report and settlement", () => {
  const reportRow = (bookingId: string, extra: Record<string, unknown> = {}) => ({
    booking_id: bookingId,
    period_start: "2031-01-01",
    period_end: "2031-01-08",
    source_coverage: JSON.stringify({ note: "SYNTHETIC" }),
    metrics_snapshot: JSON.stringify({ plays: 0 }),
    ...extra,
  });

  it("report revisions are unique per booking and period, and status fields are checked", async () => {
    const b = await insertBookingFixture(database.pool);
    await insertRow(database.pool, "report", reportRow(b.bookingId));
    await expectPgError(insertRow(database.pool, "report", reportRow(b.bookingId)), PG.unique, "report_booking_period_revision_key");
    await insertRow(database.pool, "report", reportRow(b.bookingId, { revision: 2 }));
    await expectPgError(insertRow(database.pool, "report", reportRow(b.bookingId, { revision: 3, period_end: "2031-01-01" })), PG.check, "report_period_check");
    await expectPgError(insertRow(database.pool, "report", reportRow(b.bookingId, { revision: 3, status: "PUBLISHED" })), PG.check, "report_status_fields_check");
    await expectPgError(insertRow(database.pool, "report", reportRow(b.bookingId, { revision: 0 })), PG.check, "report_revision_check");
  });

  it("a published report revision is immutable and cannot be deleted; drafts can change", async () => {
    const b = await insertBookingFixture(database.pool);
    const id = await insertRow(database.pool, "report", reportRow(b.bookingId));
    await q(`UPDATE report SET metrics_snapshot = '{"plays": 3}' WHERE id = $1`, [id]);
    await q(`UPDATE report SET status = 'PUBLISHED', approved_by = $2, approved_at = now(), published_by = $2, published_at = now() WHERE id = $1`, [id, b.staffId]);
    await expectPgError(q(`UPDATE report SET metrics_snapshot = '{"plays": 99}' WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE report SET status = 'DRAFT', published_at = NULL WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`DELETE FROM report WHERE id = $1`, [id]), PG.integrity);
    // A correction is a new revision.
    await insertRow(database.pool, "report", reportRow(b.bookingId, { revision: 2 }));
  });

  it("settlement is unique per site, period and revision, with money and status checks", async () => {
    const staffId = await insertStaff(database.pool);
    const siteId = await insertSite(database.pool);
    const row = (extra: Record<string, unknown> = {}) => ({
      site_id: siteId,
      period_start: "2031-01-01",
      period_end: "2031-02-01",
      share_bps: 3000,
      attributable_receipts_pesewas: 10_000,
      allocation_method: "SYNTHETIC pro rata",
      amount_due_pesewas: 3000,
      created_by: staffId,
      ...extra,
    });
    await insertRow(database.pool, "settlement", row());
    await expectPgError(insertRow(database.pool, "settlement", row()), PG.unique, "settlement_site_period_revision_key");
    await insertRow(database.pool, "settlement", row({ revision: 2 }));
    await insertRow(database.pool, "settlement", row({ period_start: "2031-02-01", period_end: "2031-03-01" }));
    await expectPgError(insertRow(database.pool, "settlement", row({ revision: 3, share_bps: 10_001 })), PG.check, "settlement_share_check");
    await expectPgError(insertRow(database.pool, "settlement", row({ revision: 3, amount_due_pesewas: 10_001 })), PG.check, "settlement_amounts_check");
    await expectPgError(insertRow(database.pool, "settlement", row({ revision: 3, attributable_receipts_pesewas: -1, amount_due_pesewas: 0 })), PG.check, "settlement_amounts_check");
    await expectPgError(insertRow(database.pool, "settlement", row({ revision: 3, period_end: "2031-01-01" })), PG.check, "settlement_period_check");
    await expectPgError(insertRow(database.pool, "settlement", row({ revision: 3, status: "PAID", approved_by: staffId, approved_at: new Date().toISOString(), paid_at: new Date().toISOString(), host_agreement_id: await insertRow(database.pool, "host_agreement", { site_id: siteId, version: 9, share_bps: 1, effective_from: "2031-01-01", agreement_reference: "S", signed_on: "S", allocation_method: "S", created_by: staffId }), input_hash: "a".repeat(64), calculator_version: "t", snapshot: "{}" })), PG.check, "settlement_status_fields_check");
    const paid = { revision: 3, status: "PAID", approved_by: staffId, approved_at: new Date().toISOString(), paid_at: new Date().toISOString(), manual_paid_ref: "SYNTHETIC-PAYOUT-1" };
    // B10: a frozen settlement must carry its agreement, calculation and hash.
    await expectPgError(insertRow(database.pool, "settlement", row(paid)), PG.check, "settlement_frozen_check");
    const agreementId = await insertRow(database.pool, "host_agreement", { site_id: siteId, version: 1, share_bps: 3000, effective_from: "2031-01-01", agreement_reference: "SYNTHETIC-AGR", signed_on: "SYNTHETIC", signed_confirmed: true, allocation_method: "SYNTHETIC pro rata", created_by: staffId });
    await insertRow(database.pool, "settlement", row({ ...paid, host_agreement_id: agreementId, input_hash: "a".repeat(64), calculator_version: "test", snapshot: JSON.stringify({}) }));
    await expectPgError(q(`DELETE FROM site WHERE id = $1`, [siteId]), PG.restrict, "settlement_site_id_site_id_fk");
  });
});
