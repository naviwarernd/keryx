import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auditEvent, lead } from "../../src/db/schema";
import { AdminError } from "../../src/modules/admin/errors";
import { addNote, exportCsv, getLead, listLeads, overviewCounts, updateLead } from "../../src/modules/leads/admin-service";
import { parseLeadListQuery } from "../../src/modules/leads/query";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { call, closeAppDb, configureAppEnv, deactivate, dropSessions, makeStaff, ORIGIN, type TestStaff } from "./helpers/admin";
import { expectPgError, insertLead, PG } from "./helpers/fixtures";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

// Imported after the mock is registered (vi.mock is hoisted).
import * as leadsRoute from "../../src/app/api/v1/admin/leads/route";
import * as leadRoute from "../../src/app/api/v1/admin/leads/[id]/route";
import * as notesRoute from "../../src/app/api/v1/admin/leads/[id]/notes/route";
import * as exportRoute from "../../src/app/api/v1/admin/leads/export/route";

let database: TestDatabase;
let admin: TestStaff;
let other: TestStaff;
const db = () => database.db as never;
const noStore = (r: Response) => expect(r.headers.get("cache-control")).toBe("private, no-store");
const list = (qs = "") => parseLeadListQuery(new URLSearchParams(qs)) as { ok: true; data: Parameters<typeof listLeads>[2] };
const get = async <T = Record<string, never>>(r: Response) => (await r.json()) as { data: T; error?: { code: string; fields?: Record<string, string> }; requestId: string };

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
  other = await makeStaff(database);
});
afterAll(async () => {
  await closeAppDb();
  await database.drop();
});

const version = async (id: string) => (await database.db.select().from(lead).where(eq(lead.id, id)))[0]!;
const auditCount = async () => (await database.db.select().from(auditEvent)).length;

describe("authorization on every endpoint and service method", () => {
  const someId = randomUUID();
  const endpoints: Array<[string, () => Promise<Response>, (c?: string) => Promise<Response>]> = [];
  const mk = (name: string, fn: (cookie?: string) => Promise<Response>) => endpoints.push([name, () => fn(), fn]);
  mk("GET leads", (c) => call(leadsRoute.GET, "GET", "/api/v1/admin/leads", { cookie: c }));
  mk("GET lead", (c) => call(leadRoute.GET, "GET", `/api/v1/admin/leads/${someId}`, { cookie: c }, someId));
  mk("PATCH lead", (c) => call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${someId}`, { cookie: c, body: { expectedVersion: 1, state: "CONTACTED" } }, someId));
  mk("POST note", (c) => call(notesRoute.POST, "POST", `/api/v1/admin/leads/${someId}/notes`, { cookie: c, body: { body: "x" } }, someId));
  mk("GET export", (c) => call(exportRoute.GET, "GET", "/api/v1/admin/leads/export", { cookie: c }));

  it("denies anonymous callers with 401 and a generic no-store body", async () => {
    for (const [name, , run] of endpoints) {
      const r = await run();
      expect(r.status, name).toBe(401);
      noStore(r);
      expect(await r.json()).toEqual({ error: { code: "UNAUTHENTICATED" } });
    }
  });
  it("denies a signed-in user without a staff row, inactive staff and unverified staff with 403", async () => {
    const plain = await makeStaff(database, { asStaff: false });
    const inactive = await makeStaff(database, { active: false });
    const unverified = await makeStaff(database, { verified: false });
    for (const who of [plain, inactive, unverified]) {
      for (const [name, , run] of endpoints) {
        const r = await run(who.cookie);
        expect(r.status, name).toBe(403);
        noStore(r);
        expect(await r.json()).toEqual({ error: { code: "FORBIDDEN" } });
      }
    }
  });
  it("denies revoked staff on the next request", async () => {
    const victim = await makeStaff(database);
    expect((await call(leadsRoute.GET, "GET", "/api/v1/admin/leads", { cookie: victim.cookie })).status).toBe(200);
    await deactivate(database, victim.id);
    expect((await call(leadsRoute.GET, "GET", "/api/v1/admin/leads", { cookie: victim.cookie })).status).toBe(403);
    await dropSessions(database, victim.id);
    for (const [name, , run] of endpoints) expect((await run(victim.cookie)).status, name).toBe(401);
  });
  it("denies every service method for forged contexts (unknown, non-staff, inactive, unverified)", async () => {
    const created = await insertLead(database.pool);
    const plain = await makeStaff(database, { asStaff: false });
    const inactive = await makeStaff(database, { active: false });
    const unverified = await makeStaff(database, { verified: false });
    const forged = [{ userId: "nobody" }, { userId: "" }, { userId: plain.id }, { userId: inactive.id }, { userId: unverified.id }];
    const before = await auditCount();
    for (const ctx of forged) {
      const calls = [
        () => listLeads(db(), ctx, list().data),
        () => overviewCounts(db(), ctx),
        () => getLead(db(), ctx, created.id),
        () => updateLead(db(), ctx, created.id, { expectedVersion: 1, state: "CONTACTED" }),
        () => addNote(db(), ctx, created.id, { body: "hi" }),
        () => exportCsv(db(), ctx, {}),
      ];
      for (const run of calls) await expect(run()).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    }
    expect(await auditCount()).toBe(before);
    expect((await version(created.id)).state).toBe("NEW");
  });
});

describe("lead detail and ids", () => {
  it("returns lead, notes, timeline and notification status; 404 for unknown or malformed ids", async () => {
    const l = await insertLead(database.pool);
    await database.pool.query(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type) VALUES ($1, 'LEAD_CREATED', $2, 'STAFF')`, [`k:${l.id}`, l.id]);
    const r = await call(leadRoute.GET, "GET", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie }, l.id);
    expect(r.status).toBe(200);
    noStore(r);
    const body = await get<{ lead: { id: string }; notes: unknown[]; timeline: unknown[]; notifications: Array<{ state: string }> }>(r);
    expect(body.data.lead.id).toBe(l.id);
    expect(body.data.notifications[0]?.state).toBe("PENDING");
    expect(JSON.stringify(body)).not.toMatch(/ip_address|token|secret/i);
    for (const id of [randomUUID(), "not-a-uuid", "1; drop table lead"]) {
      const miss = await call(leadRoute.GET, "GET", `/api/v1/admin/leads/${encodeURIComponent(id)}`, { cookie: admin.cookie }, id);
      expect(miss.status).toBe(404);
      noStore(miss);
      expect((await get(miss)).error?.code).toBe("NOT_FOUND");
    }
    await expect(getLead(db(), { userId: admin.id }, randomUUID())).rejects.toBeInstanceOf(AdminError);
  });
});

describe("updates, versions and transitions", () => {
  it("applies a valid transition, bumps version and writes a PII-free audit event in the same transaction", async () => {
    const l = await insertLead(database.pool, { name: "SYNTHETIC Zola Mensah", normalized_email: "zola.mensah@example.test" });
    const r = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 1, state: "CONTACTED", assignedStaffId: other.id, followUpAt: "2030-01-01T09:00:00Z" } }, l.id);
    expect(r.status).toBe(200);
    noStore(r);
    expect((await get<{ state: string; version: number }>(r)).data).toMatchObject({ state: "CONTACTED", version: 2 });
    const row = await version(l.id);
    expect(row).toMatchObject({ state: "CONTACTED", version: 2, assignedStaffId: other.id });
    const events = await database.db.select().from(auditEvent).where(eq(auditEvent.entityId, l.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: "LEAD_UPDATED", actorId: admin.id });
    expect(events[0]!.metadata).toMatchObject({ fromState: "NEW", toState: "CONTACTED", version: 2 });
    const text = JSON.stringify(events);
    expect(text).not.toMatch(/Zola|mensah|example\.test/i);
  });

  it("rejects a stale expectedVersion with 409 and no side effect", async () => {
    const l = await insertLead(database.pool);
    const auditBefore = await auditCount();
    const r = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 7, state: "CONTACTED" } }, l.id);
    expect(r.status).toBe(409);
    noStore(r);
    expect((await get(r)).error?.code).toBe("VERSION_CONFLICT");
    expect(await version(l.id)).toMatchObject({ state: "NEW", version: 1 });
    expect(await auditCount()).toBe(auditBefore);
  });

  it("lets exactly one of two concurrent PATCH requests win", async () => {
    const l = await insertLead(database.pool);
    const send = (cookie: string) =>
      call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie, body: { expectedVersion: 1, state: "CONTACTED" } }, l.id);
    const results = await Promise.all([send(admin.cookie), send(other.cookie)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await version(l.id)).toMatchObject({ state: "CONTACTED", version: 2 });
    expect((await database.db.select().from(auditEvent).where(eq(auditEvent.entityId, l.id))).length).toBe(1);
  });

  it("rejects invalid transitions with 422 and no side effect", async () => {
    const l = await insertLead(database.pool);
    const auditBefore = await auditCount();
    for (const state of ["QUALIFIED", "WON", "NEW"]) {
      const r = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 1, state, reason: "because" } }, l.id);
      expect(r.status, state).toBe(422);
      expect((await get(r)).error?.code).toBe("INVALID_TRANSITION");
    }
    expect(await version(l.id)).toMatchObject({ state: "NEW", version: 1 });
    expect(await auditCount()).toBe(auditBefore);
  });

  it("requires a reason for LOST, INVALID, DUPLICATE and reopen, and reopens with one", async () => {
    const l = await insertLead(database.pool);
    const patch = (v: number, body: Record<string, unknown>) =>
      call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: v, ...body } }, l.id);
    const noReason = await patch(1, { state: "INVALID" });
    expect(noReason.status).toBe(422);
    expect((await get(noReason)).error?.fields).toHaveProperty("reason");
    expect((await patch(1, { state: "INVALID", reason: "Spam" })).status).toBe(200);
    expect((await patch(2, { state: "NEW" })).status).toBe(422);
    expect((await patch(2, { state: "NEW", reason: "Called back" })).status).toBe(200);
    expect(await version(l.id)).toMatchObject({ state: "NEW", version: 3, stateReason: "Called back" });
    // Walk the whole forward path to WON.
    expect((await patch(3, { state: "CONTACTED" })).status).toBe(200);
    expect((await patch(4, { state: "QUALIFIED" })).status).toBe(200);
    expect((await patch(5, { state: "WON" })).status).toBe(200);
    expect((await patch(6, { state: "NEW", reason: "x" })).status).toBe(422);
  });

  it("rejects immutable and unknown fields, bad assignees and empty updates", async () => {
    const l = await insertLead(database.pool);
    const patch = (body: Record<string, unknown>) =>
      call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 1, ...body } }, l.id);
    for (const body of [{ reference: "KX-AAAAAAAA" }, { type: "HOST" }, { consentVersion: "v9" }, { utmSource: "x" }, { name: "Other" }, { state: "BOGUS" }, {}]) {
      const r = await patch(body);
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
    const unknownAssignee = await patch({ assignedStaffId: "nobody" });
    expect(unknownAssignee.status).toBe(422);
    const inactive = await makeStaff(database, { active: false });
    expect((await patch({ assignedStaffId: inactive.id })).status).toBe(422);
    expect(await version(l.id)).toMatchObject({ version: 1, assignedStaffId: null });
    // The database also protects evidence fields, even for direct SQL.
    await expectPgError(database.pool.query(`UPDATE lead SET consent_version = 'x' WHERE id = $1`, [l.id]), PG.integrity);
  });

  it("assigns to self and clears follow-up", async () => {
    const l = await insertLead(database.pool);
    const r = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 1, assignedStaffId: admin.id, followUpAt: "2030-05-05T10:00:00+00:00" } }, l.id);
    expect(r.status).toBe(200);
    const r2 = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body: { expectedVersion: 2, followUpAt: null, assignedStaffId: null } }, l.id);
    expect(r2.status).toBe(200);
    expect(await version(l.id)).toMatchObject({ assignedStaffId: null, followUpAt: null, version: 3 });
  });

  it("rejects cross-origin and origin-less mutations and oversized or malformed bodies", async () => {
    const l = await insertLead(database.pool);
    const body = { expectedVersion: 1, state: "CONTACTED" };
    for (const origin of ["https://evil.example", "null"]) {
      const r = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body, origin }, l.id);
      expect(r.status).toBe(403);
      noStore(r);
      expect((await get(r)).error?.code).toBe("ORIGIN_NOT_ALLOWED");
    }
    expect((await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, body, origin: null }, l.id)).status).toBe(403);
    expect((await call(notesRoute.POST, "POST", `/api/v1/admin/leads/${l.id}/notes`, { cookie: admin.cookie, body: { body: "x" }, origin: "https://evil.example" }, l.id)).status).toBe(403);
    const malformed = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, rawBody: "{nope" }, l.id);
    expect(malformed.status).toBe(400);
    const big = await call(leadRoute.PATCH, "PATCH", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie, rawBody: JSON.stringify({ expectedVersion: 1, reason: "x".repeat(20_000) }) }, l.id);
    expect(big.status).toBe(413);
    expect(await version(l.id)).toMatchObject({ state: "NEW", version: 1 });
  });
});

describe("notes", () => {
  it("appends notes, audits without the body and rejects UPDATE and DELETE by trigger", async () => {
    const l = await insertLead(database.pool);
    const secretBody = "Called Ama on her mobile about the wall quote";
    const r = await call(notesRoute.POST, "POST", `/api/v1/admin/leads/${l.id}/notes`, { cookie: admin.cookie, body: { body: secretBody } }, l.id);
    expect(r.status).toBe(201);
    noStore(r);
    const note = (await get<{ id: string }>(r)).data;
    const detail = await get<{ notes: Array<{ body: string; authorStaffId: string }>; timeline: Array<{ action: string }> }>(
      await call(leadRoute.GET, "GET", `/api/v1/admin/leads/${l.id}`, { cookie: admin.cookie }, l.id),
    );
    expect(detail.data.notes[0]).toMatchObject({ body: secretBody, authorStaffId: admin.id });
    expect(detail.data.timeline.map((e) => e.action)).toContain("LEAD_NOTE_ADDED");
    const events = await database.db.select().from(auditEvent).where(eq(auditEvent.entityId, l.id));
    expect(JSON.stringify(events)).not.toContain("Ama");
    expect((await version(l.id)).version).toBe(1);
    await expectPgError(database.pool.query(`UPDATE lead_note SET body = 'x' WHERE id = $1`, [note.id]), PG.integrity);
    await expectPgError(database.pool.query(`DELETE FROM lead_note WHERE id = $1`, [note.id]), PG.integrity);
  });
  it("validates length and 404s for unknown leads", async () => {
    const l = await insertLead(database.pool);
    for (const body of [{ body: "" }, { body: "   " }, { body: "x".repeat(4001) }, { body: "ok", extra: 1 }]) {
      const r = await call(notesRoute.POST, "POST", `/api/v1/admin/leads/${l.id}/notes`, { cookie: admin.cookie, body }, l.id);
      expect(r.status).toBe(422);
    }
    expect((await call(notesRoute.POST, "POST", `/api/v1/admin/leads/${l.id}/notes`, { cookie: admin.cookie, body: { body: "x".repeat(4000) } }, l.id)).status).toBe(201);
    const missing = randomUUID();
    expect((await call(notesRoute.POST, "POST", `/api/v1/admin/leads/${missing}/notes`, { cookie: admin.cookie, body: { body: "hi" } }, missing)).status).toBe(404);
  });
});

describe("list, search, pagination and counts", () => {
  it("filters by type, state, unreadNew and assignment, and validates query params", async () => {
    const marker = `FLT${Date.now()}`;
    await insertLead(database.pool, { name: `${marker} a`, type: "HOST" });
    await insertLead(database.pool, { name: `${marker} b`, state: "CONTACTED", assigned_staff_id: admin.id });
    await insertLead(database.pool, { name: `${marker} c` });
    const q = (qs: string) => call(leadsRoute.GET, "GET", `/api/v1/admin/leads?q=${marker}&${qs}`, { cookie: admin.cookie }).then((r) => get<{ items: Array<{ name: string }> }>(r));
    expect((await q("")).data.items).toHaveLength(3);
    expect((await q("type=HOST")).data.items).toHaveLength(1);
    expect((await q("state=CONTACTED")).data.items).toHaveLength(1);
    expect((await q("unreadNew=true")).data.items).toHaveLength(2);
    expect((await q("assigned=me")).data.items).toHaveLength(1);
    expect((await q("assigned=unassigned")).data.items).toHaveLength(2);
    for (const bad of ["state=BOGUS", "type=x", "limit=abc", "cursor=zzz", "unreadNew=true&state=WON"]) {
      const r = await call(leadsRoute.GET, "GET", `/api/v1/admin/leads?${bad}`, { cookie: admin.cookie });
      expect(r.status, bad).toBe(422);
      noStore(r);
    }
    const tooLong = await call(leadsRoute.GET, "GET", `/api/v1/admin/leads?q=${"a".repeat(101)}`, { cookie: admin.cookie });
    expect(tooLong.status).toBe(422);
  });

  it("treats % _ and backslash in search literally", async () => {
    const m = `ESC${Date.now()}`;
    await insertLead(database.pool, { name: `${m} 100% sure` });
    await insertLead(database.pool, { name: `${m} 100X sure` });
    await insertLead(database.pool, { name: `${m} a_b` });
    await insertLead(database.pool, { name: `${m} aXb` });
    await insertLead(database.pool, { name: `${m} back\\slash` });
    await insertLead(database.pool, { name: `${m} backXslash` });
    const names = async (term: string) => {
      const r = await call(leadsRoute.GET, "GET", `/api/v1/admin/leads?q=${encodeURIComponent(term)}`, { cookie: admin.cookie });
      return (await get<{ items: Array<{ name: string }> }>(r)).data.items.map((i) => i.name);
    };
    expect(await names(`${m} 100%`)).toEqual([`${m} 100% sure`]);
    expect(await names(`${m} a_b`)).toEqual([`${m} a_b`]);
    expect(await names(`${m} back\\`)).toEqual([`${m} back\\slash`]);
    expect(await names("%")).not.toHaveLength(0); // literal % matches only rows containing a percent sign
    expect((await names("%")).every((n) => n.includes("%"))).toBe(true);
    expect(await names("'; DROP TABLE lead; --")).toEqual([]);
    expect((await get<{ items: unknown[] }>(await call(leadsRoute.GET, "GET", "/api/v1/admin/leads", { cookie: admin.cookie }))).data.items.length).toBeGreaterThan(0);
  });

  it("searches reference and email", async () => {
    const l = await insertLead(database.pool, { normalized_email: "findme.unique@example.test" });
    const byEmail = await get<{ items: Array<{ id: string }> }>(await call(leadsRoute.GET, "GET", "/api/v1/admin/leads?q=findme.unique", { cookie: admin.cookie }));
    expect(byEmail.data.items.map((i) => i.id)).toEqual([l.id]);
    const byRef = await get<{ items: Array<{ id: string }> }>(await call(leadsRoute.GET, "GET", `/api/v1/admin/leads?q=${l.reference.toLowerCase()}`, { cookie: admin.cookie }));
    expect(byRef.data.items.map((i) => i.id)).toEqual([l.id]);
  });

  it("paginates with bounds and a cursor that stays stable while rows are inserted", async () => {
    const m = `PAGE${Date.now()}`;
    await database.pool.query(
      `INSERT INTO lead (reference, type, name, organization, normalized_email, consent_version, consent_ack_at, created_at)
       SELECT 'KX-P' || lpad(i::text, 7, '0'), 'ADVERTISER', $1 || ' ' || i, 'SYNTHETIC', 'p@example.test', 'v', now(), now() - (i || ' seconds')::interval
       FROM generate_series(1, 60) AS i`,
      [m],
    );
    const page = async (qs: string) => get<{ items: Array<{ id: string; name: string }>; nextCursor: string | null }>(await call(leadsRoute.GET, "GET", `/api/v1/admin/leads?q=${m}&${qs}`, { cookie: admin.cookie }));
    const first = await page("");
    expect(first.data.items).toHaveLength(25);
    expect((await page("limit=1")).data.items).toHaveLength(25);
    expect((await page("limit=500")).data.items).toHaveLength(60);
    expect((await page("limit=30")).data.items).toHaveLength(30);
    // New rows arrive between page 1 and page 2: they sort before the cursor and must not shift page 2.
    await database.pool.query(
      `INSERT INTO lead (reference, type, name, organization, normalized_email, consent_version, consent_ack_at)
       SELECT 'KX-Q' || lpad(i::text, 7, '0'), 'ADVERTISER', $1 || ' new ' || i, 'SYNTHETIC', 'p@example.test', 'v', now() FROM generate_series(1, 5) AS i`,
      [m],
    );
    const second = await page(`cursor=${first.data.nextCursor}`);
    const third = await page(`cursor=${second.data.nextCursor}`);
    const seen = [...first.data.items, ...second.data.items, ...third.data.items].map((i) => i.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength(60);
    expect([...second.data.items, ...third.data.items].some((i) => i.name.includes(" new "))).toBe(false);
    expect(third.data.nextCursor).toBeNull();
  });

  it("returns real counts", async () => {
    const before = await overviewCounts(db(), { userId: admin.id });
    const soon = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const past = new Date(Date.now() - 86_400_000).toISOString();
    await insertLead(database.pool, { follow_up_at: soon });
    await insertLead(database.pool, { follow_up_at: past, state: "CONTACTED" });
    await insertLead(database.pool, { state: "WON", follow_up_at: past, created_at: new Date(Date.now() - 40 * 86_400_000).toISOString() });
    const after = await overviewCounts(db(), { userId: admin.id });
    expect(after.total - before.total).toBe(3);
    expect(after.byState.NEW - before.byState.NEW).toBe(1);
    expect(after.byState.CONTACTED - before.byState.CONTACTED).toBe(1);
    expect(after.byState.WON - before.byState.WON).toBe(1);
    expect(after.created.last30Days - before.created.last30Days).toBe(2);
    expect(after.created.today - before.created.today).toBe(2);
    expect(after.followUps.next7Days - before.followUps.next7Days).toBe(1);
    expect(after.followUps.overdue - before.followUps.overdue).toBe(1);
  });
});

describe("csv export", () => {
  it("is audited, filter-scoped, sanitized, capped at 1000 rows and excludes sensitive columns", async () => {
    const m = `CSV${Date.now()}`;
    await insertLead(database.pool, { name: `=HYPERLINK("http://x","${m}")`, organization: "@SUM(1)", phone_e164: "+233201234567", brief: "private brief text" });
    await insertLead(database.pool, { name: `${m}\tTab`, organization: "-1+1", normalized_email: "+evil@example.test" });
    await insertLead(database.pool, { name: `Comma, "Quote" ${m}`, organization: "line\nbreak" });
    const auditBefore = (await database.db.select().from(auditEvent).where(eq(auditEvent.action, "LEADS_EXPORTED"))).length;
    const r = await call(exportRoute.GET, "GET", `/api/v1/admin/leads/export?q=${m}`, { cookie: admin.cookie });
    expect(r.status).toBe(200);
    noStore(r);
    expect(r.headers.get("content-type")).toMatch(/^text\/csv/);
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="[^"]+\.csv"$/);
    const text = await r.text();
    expect(text).toContain(`"'=HYPERLINK(""http://x"",""${m}"")"`);
    expect(text).toContain("'@SUM(1)");
    expect(text).toContain(",+233201234567,");
    expect(text).not.toContain("'+233201234567");
    expect(text).toContain("'-1+1");
    expect(text).toContain("'+evil@example.test");
    expect(text).toContain(`"Comma, ""Quote"" ${m}"`);
    expect(text).not.toContain("private brief text");
    expect(text).not.toMatch(/ip_address|token|secret/i);
    for (const line of text.split("\r\n").slice(1, -1)) {
      for (const cell of line.split(",")) {
        const bare = cell.replace(/^"/, "");
        if (!/^\+[0-9]{8,15}$/.test(bare)) expect(bare).not.toMatch(/^[=+\-@\t\r]/);
      }
    }
    const events = await database.db.select().from(auditEvent).where(eq(auditEvent.action, "LEADS_EXPORTED"));
    expect(events.length).toBe(auditBefore + 1);
    const last = events[events.length - 1]!;
    expect(last.metadata).toMatchObject({ rowCount: 3, filterKeys: "q" });
    expect(JSON.stringify(last)).not.toContain(m);

    await database.pool.query(
      `INSERT INTO lead (reference, type, name, organization, normalized_email, consent_version, consent_ack_at)
       SELECT 'KX-C' || lpad(i::text, 7, '0'), 'HOST', $1 || ' bulk ' || i, 'SYNTHETIC', 'c@example.test', 'v', now() FROM generate_series(1, 1005) AS i`,
      [m],
    );
    const capped = await (await call(exportRoute.GET, "GET", `/api/v1/admin/leads/export?q=${m}`, { cookie: admin.cookie })).text();
    expect(capped.split("\r\n").length - 2).toBe(1000);
    const scoped = await (await call(exportRoute.GET, "GET", `/api/v1/admin/leads/export?q=${m}&type=ADVERTISER`, { cookie: admin.cookie })).text();
    expect(scoped.split("\r\n").length - 2).toBe(3);
  });
  it("rejects bad filters", async () => {
    const r = await call(exportRoute.GET, "GET", "/api/v1/admin/leads/export?state=BOGUS", { cookie: admin.cookie });
    expect(r.status).toBe(422);
    noStore(r);
  });
});

describe("origin constant", () => {
  it("uses the configured trusted origin", () => {
    expect(ORIGIN).toBe("http://localhost:3000");
  });
});
