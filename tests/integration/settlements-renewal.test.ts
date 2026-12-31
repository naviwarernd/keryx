import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";
import { insertLead, insertStaff } from "./helpers/fixtures";
import { insertBookingFixture, type BookingFixture } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as renewalQuoteRoute from "../../src/app/api/v1/admin/leads/[id]/renewal-quote/route";
import { getLead } from "../../src/modules/leads/admin-service";
import { renewalRequestsOfBooking, startRenewalQuote } from "../../src/modules/renewals/service";

/** B10 renewals for staff: linkage visible in admin, and "Start renewal quote" makes exactly one DRAFT quote without prices, holds or commitments. */
let database: TestDatabase;
let admin: TestStaff;
let b: BookingFixture;
const db = () => database.db as never;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
type Json = { data?: any; error?: { code: string }; requestId: string }; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.ENABLE_PILOT_PORTAL = "true";
  admin = await makeStaff(database);
  b = await insertBookingFixture(database.pool);
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});
const renewalLead = (extra: Record<string, unknown> = {}) => insertLead(database.pool, { source: "portal_renewal", source_booking_id: b.bookingId, ...extra });

describe("renewal linkage in admin", () => {
  it("shows source and linked booking on the lead and lists renewal requests on the booking", async () => {
    const lead = await renewalLead();
    const plain = await insertLead(database.pool);
    const detail = await getLead(db(), { userId: admin.id }, lead.id);
    expect(detail.renewal).toMatchObject({ leadId: lead.id, source: "portal_renewal", booking: { id: b.bookingId }, quote: null });
    expect((await getLead(db(), { userId: admin.id }, plain.id)).renewal).toBeNull();
    const list = await renewalRequestsOfBooking(db(), { userId: admin.id }, b.bookingId);
    expect(list.map((r) => r.leadId)).toContain(lead.id);
    expect(list.map((r) => r.leadId)).not.toContain(plain.id);
    await expect(renewalRequestsOfBooking(db(), { userId: await insertStaff(database.pool).then(async (id) => (await q(`UPDATE staff SET active = false WHERE user_id = $1`, [id]), id)) }, b.bookingId)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("start renewal quote", () => {
  it("creates exactly one DRAFT quote with no lines, no prices, no hold and no booking", async () => {
    const lead = await renewalLead();
    const before = { booking: await count("booking"), reservation: await count("reservation"), invoice: await count("invoice"), quote: await count("quote") };
    const res = await callRoute(renewalQuoteRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, { id: lead.id });
    expect(res.status).toBe(201);
    const out = ((await res.json()) as Json).data;
    expect(out).toMatchObject({ created: true, leadId: lead.id, previousBookingId: b.bookingId });
    expect(await count("quote")).toBe(before.quote + 1);
    const quote = (await q(`SELECT * FROM quote WHERE id = $1`, [out.quoteId])).rows[0];
    expect(quote).toMatchObject({ status: "DRAFT", lead_id: lead.id, organization_id: b.orgId, revision: 1, supersedes_quote_id: null });
    expect([quote.subtotal_pesewas, quote.tax_pesewas, quote.total_pesewas]).toEqual(["0", "0", "0"]);
    expect(await count("booking")).toBe(before.booking);
    expect(await count("reservation")).toBe(before.reservation);
    expect(await count("invoice")).toBe(before.invoice);
    expect((await q(`SELECT count(*)::int n FROM quote_line WHERE quote_id = $1`, [out.quoteId])).rows[0].n).toBe(0);
    expect((await q(`SELECT count(*)::int n FROM reservation WHERE quote_line_id IN (SELECT id FROM quote_line WHERE quote_id = $1)`, [out.quoteId])).rows[0].n).toBe(0);
    const audit = (await q(`SELECT metadata FROM audit_event WHERE action = 'QUOTE_CREATED' AND entity_id = $1`, [out.quoteId])).rows[0].metadata;
    expect(audit).toMatchObject({ previousBookingId: b.bookingId, renewal: true, totalPesewas: 0 });

    // the linkage now shows the quote, and a second call returns it without creating another
    expect((await getLead(db(), { userId: admin.id }, lead.id)).renewal?.quote).toMatchObject({ id: out.quoteId, status: "DRAFT" });
    const again = await callRoute(renewalQuoteRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, { id: lead.id });
    expect(again.status).toBe(200);
    expect(((await again.json()) as Json).data).toMatchObject({ created: false, quoteId: out.quoteId });
    expect(await count("quote")).toBe(before.quote + 1);
  });

  it("concurrent calls make one quote", async () => {
    const lead = await renewalLead();
    const quotes = await count("quote");
    const results = await Promise.all([1, 2, 3].map(() => startRenewalQuote(db(), { userId: admin.id }, lead.id)));
    expect(new Set(results.map((r) => r.quoteId)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await count("quote")).toBe(quotes + 1);
  });

  it("refuses leads that are not portal renewals, closed renewals and unknown ids, and non-staff", async () => {
    const plain = await insertLead(database.pool);
    await expect(startRenewalQuote(db(), { userId: admin.id }, plain.id)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    const lost = await renewalLead({ state: "LOST", state_reason: "SYNTHETIC" });
    await expect(startRenewalQuote(db(), { userId: admin.id }, lost.id)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(startRenewalQuote(db(), { userId: admin.id }, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const quotes = await count("quote");
    const outsider = await makeStaff(database, { asStaff: false });
    const open = await renewalLead();
    const res = await callRoute(renewalQuoteRoute.POST, "POST", "/x", { cookie: outsider.cookie, body: {} }, { id: open.id });
    expect(res.status).toBe(403);
    expect((await callRoute(renewalQuoteRoute.POST, "POST", "/x", { body: {} }, { id: open.id })).status).toBe(401);
    expect((await callRoute(renewalQuoteRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {}, origin: "https://evil.example" }, { id: open.id })).status).toBe(403);
    expect(await count("quote")).toBe(quotes);
    delete process.env.ENABLE_PILOT_PORTAL;
    expect((await callRoute(renewalQuoteRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, { id: open.id })).status).toBe(404);
    expect(await count("quote")).toBe(quotes);
    process.env.ENABLE_PILOT_PORTAL = "true";
  });
});
