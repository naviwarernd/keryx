import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";
import { expectPgError, PG } from "./helpers/fixtures";
import { insertBookingFixture, insertRow, type BookingFixture } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as renewalRoute from "../../src/app/api/v1/portal/bookings/[id]/renewal/route";
import { getDb } from "../../src/db/client";
import type { Database } from "../../src/db/client";
import { requestRenewal } from "../../src/modules/portal/service";
import { processForResource } from "../../src/modules/notifications/worker";
import type { EmailAdapter, EmailMessage } from "../../src/modules/notifications/email/types";

let database: TestDatabase;
let admin: TestStaff;
let outsider: TestStaff;

type Json = { data?: { reference?: string; received?: boolean }; error?: { code: string; fields?: Record<string, string> }; requestId: string };
const json = async (r: Response) => (await r.json()) as Json;
const q = (sql: string, params: unknown[] = []) => database.pool.query(sql, params);
const count = async (t: string) => Number((await q(`SELECT count(*)::int n FROM ${t}`)).rows[0].n);
const BRIEF = "SENTINEL-BRIEF-TEXT renew the same wall please";
const body = (extra: Record<string, unknown> = {}) => ({ privacyAcknowledged: true, brief: BRIEF, ...extra });
let seq = 0;
const key = () => `renewal-key-${Date.now()}-${++seq}`;
/** The renewal limit (5 per 15 minutes per member) is covered in portal-bookings.test.ts; here each call starts with empty counters. */
const post = async (cookie: string | undefined, id: string, payload: unknown = body(), idempotencyKey: string | null = key(), extra: { origin?: string | null; keepLimits?: boolean } = {}) => {
  if (!extra.keepLimits) await q("DELETE FROM rate_limit_window");
  return callRoute(renewalRoute.POST, "POST", `/api/v1/portal/bookings/${id}/renewal`, { cookie, body: payload, origin: extra.origin, headers: idempotencyKey ? { "idempotency-key": idempotencyKey } : {} }, { id });
};

async function member(b: BookingFixture, role = "ADVERTISER_ADMIN", status = "ACTIVE"): Promise<TestStaff> {
  const u = await makeStaff(database, { asStaff: false });
  await insertRow(database.pool, "membership", { organization_id: b.orgId, user_id: u.id, role, status });
  return u;
}
const setStatus = async (b: BookingFixture, ...steps: string[]) => {
  for (const s of steps) {
    if (s === "SCHEDULED") await q(`INSERT INTO booking_schedule (booking_id, operating_window, device_reference, recorded_by) SELECT $1, '06:00-22:00', 'SYNTHETIC-DEVICE', $2 WHERE NOT EXISTS (SELECT 1 FROM booking_schedule WHERE booking_id = $1)`, [b.bookingId, b.staffId]);
    if (s === "LIVE") await q(`INSERT INTO booking_activation (booking_id, activated_at, confirmed_by, evidence_note) SELECT $1, now(), $2, 'SYNTHETIC evidence' WHERE NOT EXISTS (SELECT 1 FROM booking_activation WHERE booking_id = $1)`, [b.bookingId, b.staffId]);
    await q(`UPDATE booking SET status = $2 WHERE id = $1`, [b.bookingId, s]);
  }
};
const leadsOf = async (bookingId: string) => (await q(`SELECT * FROM lead WHERE source_booking_id = $1 ORDER BY created_at`, [bookingId])).rows;
const sideEffects = async () => ({ quote: await count("quote"), booking: await count("booking"), reservation: await count("reservation"), invoice: await count("invoice") });

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.ENABLE_PILOT_PORTAL = "true";
  process.env.RATE_LIMIT_HMAC_SECRET = "r".repeat(40);
  admin = await makeStaff(database);
  outsider = await makeStaff(database, { asStaff: false });
});
afterAll(async () => {
  for (const k of ["ENABLE_PILOT_PORTAL", "RATE_LIMIT_HMAC_SECRET"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

describe("renewal request", () => {
  it("creates exactly one linked lead for a live booking and nothing else, and audits without PII", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    await setStatus(b, "SCHEDULED", "LIVE");
    const before = await sideEffects();
    const r = await post(owner.cookie, b.bookingId, body({ preferredStart: "2031-02-01", preferredEndExclusive: "2031-02-08" }));
    const res = await json(r);
    expect(r.status).toBe(201);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(res.data).toEqual({ reference: expect.stringMatching(/^KX-[A-Z0-9]{8}$/), received: true });

    const leads = await leadsOf(b.bookingId);
    expect(leads).toHaveLength(1);
    const email = (await q(`SELECT email FROM "user" WHERE id = $1`, [owner.id])).rows[0].email;
    expect(leads[0]).toMatchObject({
      reference: res.data!.reference,
      type: "ADVERTISER",
      state: "NEW",
      source: "portal_renewal",
      source_booking_id: b.bookingId,
      normalized_email: email,
      placement_id: b.placementId,
      area: "Area",
      brief: BRIEF,
      marketing_opt_in_at: null,
    });
    expect([leads[0].requested_start.toISOString().slice(0, 10), leads[0].requested_end.toISOString().slice(0, 10)]).toEqual(["2031-02-01", "2031-02-08"]);
    expect(leads[0].organization).toMatch(/^SYNTHETIC Org/);
    // A lead, never a commitment.
    expect(await sideEffects()).toEqual(before);

    const outbox = (await q(`SELECT kind, recipient_type, resource_id FROM outbox WHERE resource_id = $1`, [String(leads[0].id)])).rows;
    expect(outbox).toEqual([{ kind: "LEAD_CREATED", recipient_type: "STAFF", resource_id: leads[0].id }]);
    const audit = (await q(`SELECT actor_type, actor_id, entity_type, action, metadata FROM audit_event WHERE entity_id = $1`, [leads[0].id])).rows;
    expect(audit).toEqual([{ actor_type: "USER", actor_id: owner.id, entity_type: "lead", action: "PORTAL_RENEWAL_REQUESTED", metadata: { source: "portal_renewal", bookingId: b.bookingId } }]);
    const allAudit = JSON.stringify((await q(`SELECT * FROM audit_event`)).rows);
    for (const pii of [BRIEF, email, "SENTINEL-BRIEF-TEXT"]) expect(allAudit).not.toContain(pii);
    expect(JSON.stringify((await q(`SELECT * FROM outbox`)).rows)).not.toContain("SENTINEL-BRIEF-TEXT");
  });

  it("the owner notification email carries the reference and never the brief", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    await setStatus(b, "SCHEDULED", "LIVE");
    const res = await json(await post(owner.cookie, b.bookingId));
    const [lead] = await leadsOf(b.bookingId);
    const sent: EmailMessage[] = [];
    const adapter: EmailAdapter = { kind: "log", send: async (m) => (sent.push(m), { id: "m1" }) };
    await processForResource(database.db as unknown as Database, adapter, lead.id, { ownerTo: "owner@example.test", appUrl: "https://app.test" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("owner@example.test");
    expect(JSON.stringify(sent[0])).toContain(res.data!.reference!);
    expect(JSON.stringify(sent[0])).not.toContain("SENTINEL-BRIEF-TEXT");
    expect(JSON.stringify(sent[0])).not.toContain(lead.normalized_email);
  });

  it("is idempotent: the same key replays, a different payload under it is a 409, and another key reuses the open lead", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    await setStatus(b, "SCHEDULED", "LIVE", "COMPLETED");
    const k = key();
    const first = await json(await post(owner.cookie, b.bookingId, body(), k));
    const again = await post(owner.cookie, b.bookingId, body(), k);
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replay")).toBe("true");
    expect((await json(again)).data).toEqual(first.data);
    const conflict = await post(owner.cookie, b.bookingId, body({ brief: "different" }), k);
    expect(conflict.status).toBe(409);
    expect((await json(conflict)).error?.code).toBe("IDEMPOTENCY_CONFLICT");
    // Another key while the first lead is open is a typed 409 that names the open reference, never a misleading success (ADR 0014).
    const idemBefore = (await q(`SELECT count(*)::int n FROM idempotency WHERE scope LIKE 'portal.renewal:%'`)).rows[0].n;
    const otherRes = await post(owner.cookie, b.bookingId, body({ brief: "A brand new brief that must not be lost silently" }), key());
    expect(otherRes.status).toBe(409);
    const other = await json(otherRes);
    expect(other.data).toBeUndefined();
    expect(other.error).toMatchObject({ code: "RENEWAL_ALREADY_OPEN", fields: { reference: first.data?.reference } });
    expect(await leadsOf(b.bookingId)).toHaveLength(1);
    // The refused request leaves no idempotency claim behind, so a retry gets the same typed answer.
    expect((await q(`SELECT count(*)::int n FROM idempotency WHERE scope LIKE 'portal.renewal:%'`)).rows[0].n).toBe(idemBefore);
    // Once staff has closed the first lead, a new renewal request is a new lead.
    await q(`UPDATE lead SET state = 'LOST', state_reason = 'SYNTHETIC' WHERE source_booking_id = $1`, [b.bookingId]);
    const next = await json(await post(owner.cookie, b.bookingId, body(), key()));
    expect(next.data?.reference).not.toBe(first.data?.reference);
    expect(await leadsOf(b.bookingId)).toHaveLength(2);
  });

  it("concurrent renewals produce one lead, with the same key and with different keys", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    const second = await member(b);
    await setStatus(b, "SCHEDULED", "LIVE");
    const db = getDb();
    const sameKey = key();
    // Straight to the service: the route test helper shares one request-header slot, so cookies cannot be mixed concurrently.
    const run = (userId: string, k: string) => requestRenewal(db, { userId, organizationId: b.orgId }, b.bookingId, body(), { idempotencyKey: k });
    const settled = await Promise.allSettled([
      ...Array.from({ length: 4 }, () => run(owner.id, sameKey)),
      ...Array.from({ length: 4 }, () => run(second.id, key())),
      ...Array.from({ length: 4 }, () => run(owner.id, key())),
    ]);
    const created = settled.filter((x) => x.status === "fulfilled" && !x.value.replayed);
    expect(created).toHaveLength(1);
    // Every other call either replays the winning key or gets the typed already-open error carrying the same reference.
    const reference = (created[0] as PromiseFulfilledResult<{ reference: string }>).value.reference;
    for (const x of settled) {
      if (x.status === "fulfilled") expect(x.value.reference).toBe(reference);
      else expect(x.reason).toMatchObject({ code: "RENEWAL_ALREADY_OPEN", fields: { reference } });
    }
    expect(await leadsOf(b.bookingId)).toHaveLength(1);
    expect((await q(`SELECT count(*)::int n FROM outbox o JOIN lead l ON l.id::text = o.resource_id WHERE l.source_booking_id = $1`, [b.bookingId])).rows[0].n).toBe(1);
  });

  it("only LIVE and COMPLETED bookings are eligible", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    const attempt = async () => post(owner.cookie, b.bookingId);
    for (const step of [[], ["SCHEDULED"]]) {
      await setStatus(b, ...step);
      const r = await attempt();
      expect(r.status).toBe(422);
      expect((await json(r)).error?.code).toBe("INVALID_TRANSITION");
    }
    const c = await insertBookingFixture(database.pool);
    const cm = await member(c);
    await insertRow(database.pool, "booking_cancellation", { booking_id: c.bookingId, reason: "SYNTHETIC", financial_handling: "NO_REFUND_DUE", release_from: "2031-01-01", released_reservations: 0, kept_reservations: 0, cancelled_by: c.staffId });
    await q(`UPDATE booking SET status = 'CANCELLED', cancelled_at = now(), cancellation_effective_at = now(), cancellation_reason = 'SYNTHETIC' WHERE id = $1`, [c.bookingId]);
    expect((await post(cm.cookie, c.bookingId)).status).toBe(422);
    expect(await leadsOf(b.bookingId)).toHaveLength(0);
    expect(await leadsOf(c.bookingId)).toHaveLength(0);
    await setStatus(b, "LIVE");
    expect((await post(owner.cookie, b.bookingId)).status).toBe(201);
  });

  it("denies viewers, revoked members, members of other organizations, staff without a membership and anonymous callers, creating nothing", async () => {
    const b = await insertBookingFixture(database.pool);
    const o = await insertBookingFixture(database.pool);
    await setStatus(b, "SCHEDULED", "LIVE");
    const viewer = await member(b, "ADVERTISER_VIEWER");
    const revoked = await member(b, "ADVERTISER_ADMIN", "REVOKED");
    const foreign = await member(o);
    const before = { leads: await count("lead"), outbox: await count("outbox"), audit: await count("audit_event"), idem: await count("idempotency") };
    expect((await post(viewer.cookie, b.bookingId)).status).toBe(403);
    for (const who of [revoked, foreign, admin, outsider]) expect((await post(who.cookie, b.bookingId)).status).toBe(404);
    expect((await post(undefined, b.bookingId)).status).toBe(401);
    expect(await post(foreign.cookie, "00000000-0000-4000-8000-000000000000").then(json)).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect({ leads: await count("lead"), outbox: await count("outbox"), audit: await count("audit_event"), idem: await count("idempotency") }).toEqual(before);
  });

  it("validates the request: key, privacy acknowledgement, dates, unknown fields and origin", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    await setStatus(b, "SCHEDULED", "LIVE");
    const code = async (r: Response) => ({ status: r.status, body: await json(r) });
    expect((await code(await post(owner.cookie, b.bookingId, body(), null))).body.error?.fields?.idempotencyKey).toBeDefined();
    expect((await code(await post(owner.cookie, b.bookingId, body(), "short"))).status).toBe(422);
    expect((await code(await post(owner.cookie, b.bookingId, { brief: "x" }))).body.error?.fields?.privacyAcknowledged).toBeDefined();
    expect((await code(await post(owner.cookie, b.bookingId, body({ preferredStart: "2031-02-01" })))).status).toBe(422);
    expect((await code(await post(owner.cookie, b.bookingId, body({ preferredStart: "2031-02-08", preferredEndExclusive: "2031-02-01" })))).status).toBe(422);
    expect((await code(await post(owner.cookie, b.bookingId, body({ brief: "x".repeat(1501) })))).status).toBe(422);
    expect((await code(await post(owner.cookie, b.bookingId, body({ state: "WON", email: "x@y.test", organization: "Other" })))).body.error?.fields).toMatchObject({ state: expect.any(String), email: expect.any(String), organization: expect.any(String) });
    expect((await post(owner.cookie, b.bookingId, [])).status).toBe(422);
    expect((await post(owner.cookie, b.bookingId, body(), key(), { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(owner.cookie, b.bookingId, body(), key(), { origin: null })).status).toBe(403);
    const malformed = await callRoute(renewalRoute.POST, "POST", "/x", { cookie: owner.cookie, rawBody: "{nope", headers: { "idempotency-key": key() } }, { id: b.bookingId });
    expect(malformed.status).toBe(400);
    expect(await leadsOf(b.bookingId)).toHaveLength(0);
  });

  it("the service re-authorizes by itself", async () => {
    const b = await insertBookingFixture(database.pool);
    const owner = await member(b);
    const viewer = await member(b, "ADVERTISER_VIEWER");
    await setStatus(b, "SCHEDULED", "LIVE");
    const db = getDb();
    const opts = { idempotencyKey: key() };
    await expect(requestRenewal(db, { userId: viewer.id, organizationId: b.orgId }, b.bookingId, body(), opts)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(requestRenewal(db, { userId: outsider.id, organizationId: b.orgId }, b.bookingId, body(), opts)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(requestRenewal(db, { userId: admin.id, organizationId: b.orgId }, b.bookingId, body(), opts)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(requestRenewal(db, { userId: owner.id, organizationId: b.orgId }, "nope", body(), opts)).rejects.toMatchObject({ code: "NOT_FOUND" });
    const other = await insertBookingFixture(database.pool);
    await expect(requestRenewal(db, { userId: owner.id, organizationId: b.orgId }, other.bookingId, body(), opts)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await leadsOf(b.bookingId)).toHaveLength(0);
  });
});

describe("lead source constraints", () => {
  it("source and booking come as a pair, only portal_renewal is allowed, and both are immutable", async () => {
    const b = await insertBookingFixture(database.pool);
    const base = { type: "ADVERTISER", name: "SYNTHETIC", organization: "SYNTHETIC", normalized_email: "x@example.test", consent_version: "v1", consent_ack_at: new Date().toISOString() };
    const ref = () => `KX-${Math.random().toString(36).slice(2, 10).toUpperCase().padEnd(8, "A")}`;
    await expectPgError(insertRow(database.pool, "lead", { ...base, reference: ref(), source: "portal_renewal" }), PG.check, "lead_source_check");
    await expectPgError(insertRow(database.pool, "lead", { ...base, reference: ref(), source_booking_id: b.bookingId }), PG.check, "lead_source_check");
    await expectPgError(insertRow(database.pool, "lead", { ...base, reference: ref(), source: "other", source_booking_id: b.bookingId }), PG.check, "lead_source_check");
    const id = await insertRow(database.pool, "lead", { ...base, reference: ref(), source: "portal_renewal", source_booking_id: b.bookingId });
    await expectPgError(q(`UPDATE lead SET source = NULL, source_booking_id = NULL WHERE id = $1`, [id]), PG.integrity);
    await expectPgError(q(`UPDATE lead SET source_booking_id = $2 WHERE id = $1`, [id, (await insertBookingFixture(database.pool)).bookingId]), PG.integrity);
    await q(`UPDATE lead SET state = 'CONTACTED' WHERE id = $1`, [id]);
    // Bookings are never deleted (trigger), and the foreign key would also refuse it while a renewal lead points at the booking.
    await expectPgError(q(`DELETE FROM booking WHERE id = $1`, [b.bookingId]), PG.integrity);
  });
});
