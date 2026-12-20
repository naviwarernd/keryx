import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auditEvent } from "../../src/db/schema";
import { listOutbox, retryOutbox } from "../../src/modules/notifications/admin-service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { call, closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as outboxRoute from "../../src/app/api/v1/admin/outbox/route";
import * as retryRoute from "../../src/app/api/v1/admin/outbox/[id]/retry/route";

let database: TestDatabase;
let admin: TestStaff;
const db = () => database.db as never;
const noStore = (r: Response) => expect(r.headers.get("cache-control")).toBe("private, no-store");

async function insertOutbox(state: string, extra: { next?: string; lease?: boolean; attempts?: number } = {}): Promise<string> {
  const result = await database.pool.query<{ id: string }>(
    `INSERT INTO outbox (event_key, kind, resource_id, recipient_type, state, next_attempt_at, lease_until, attempt_count, last_error_code)
     VALUES ($1, 'LEAD_CREATED', $2, 'STAFF', $3, COALESCE($4::timestamptz, now()), $5, $6, $7) RETURNING id`,
    [`k:${randomUUID()}`, randomUUID(), state, extra.next ?? null, extra.lease ? new Date(Date.now() + 60_000) : null, extra.attempts ?? 0, state === "FAILED" ? "PROVIDER_ERROR" : null],
  );
  return result.rows[0]!.id;
}
const row = async (id: string) => (await database.pool.query(`SELECT * FROM outbox WHERE id = $1`, [id])).rows[0];

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
});
afterAll(async () => {
  await closeAppDb();
  await database.drop();
});

describe("outbox admin authorization", () => {
  it("denies anonymous, non-staff, inactive and revoked callers on both endpoints and the services", async () => {
    const id = await insertOutbox("FAILED");
    const plain = await makeStaff(database, { asStaff: false });
    const inactive = await makeStaff(database, { active: false });
    const calls = (cookie?: string) => [
      call(outboxRoute.GET, "GET", "/api/v1/admin/outbox", { cookie }),
      call(retryRoute.POST, "POST", `/api/v1/admin/outbox/${id}/retry`, { cookie }, id),
    ];
    for (const r of await Promise.all(calls())) {
      expect(r.status).toBe(401);
      noStore(r);
    }
    for (const who of [plain, inactive]) for (const r of await Promise.all(calls(who.cookie))) expect(r.status).toBe(403);
    for (const ctx of [{ userId: "nobody" }, { userId: plain.id }, { userId: inactive.id }]) {
      await expect(listOutbox(db(), ctx, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(retryOutbox(db(), ctx, id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    expect((await row(id)).state).toBe("FAILED");
  });
});

describe("outbox list and retry", () => {
  it("lists with state filter and cursor pagination, exposing references only", async () => {
    await database.pool.query(
      `INSERT INTO outbox (event_key, kind, resource_id, recipient_type, state, created_at)
       SELECT 'list:' || i, 'LEAD_CREATED', gen_random_uuid()::text, 'STAFF', 'PENDING', now() - (i || ' seconds')::interval FROM generate_series(1, 30) AS i`,
    );
    await insertOutbox("SENT");
    const page = async (qs: string) => (await (await call(outboxRoute.GET, "GET", `/api/v1/admin/outbox?${qs}`, { cookie: admin.cookie })).json()) as { data: { items: Array<{ id: string; state: string }>; nextCursor: string | null } };
    const first = await page("state=PENDING");
    expect(first.data.items).toHaveLength(25);
    const second = await page(`state=PENDING&cursor=${first.data.nextCursor}`);
    expect(second.data.items.length).toBeGreaterThanOrEqual(5);
    expect(new Set([...first.data.items, ...second.data.items].map((i) => i.id)).size).toBe(first.data.items.length + second.data.items.length);
    expect(first.data.items.every((i) => i.state === "PENDING")).toBe(true);
    expect(JSON.stringify(first)).not.toMatch(/provider_message_id|providerMessageId|email/i);
    for (const bad of ["state=BOGUS", "cursor=zzz", "limit=abc"]) expect((await call(outboxRoute.GET, "GET", `/api/v1/admin/outbox?${bad}`, { cookie: admin.cookie })).status).toBe(422);
  });

  it("re-queues FAILED items to PENDING with an audit event and does not send", async () => {
    const id = await insertOutbox("FAILED", { attempts: 3, lease: true });
    const r = await call(retryRoute.POST, "POST", `/api/v1/admin/outbox/${id}/retry`, { cookie: admin.cookie }, id);
    expect(r.status).toBe(200);
    noStore(r);
    const after = await row(id);
    expect(after).toMatchObject({ state: "PENDING", lease_until: null, attempt_count: 3, provider_message_id: null });
    expect(Date.now() - new Date(after.next_attempt_at).getTime()).toBeLessThan(10_000);
    const events = await database.db.select().from(auditEvent).where(eq(auditEvent.entityId, id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: "OUTBOX_RETRY_QUEUED", actorId: admin.id });
  });

  it("re-queues stuck PENDING items and refuses fresh PENDING, PROCESSING and SENT with 409", async () => {
    const stuck = await insertOutbox("PENDING", { next: new Date(Date.now() - 3_600_000).toISOString() });
    expect((await call(retryRoute.POST, "POST", `/api/v1/admin/outbox/${stuck}/retry`, { cookie: admin.cookie }, stuck)).status).toBe(200);
    const auditBefore = (await database.db.select().from(auditEvent)).length;
    for (const state of ["PENDING", "PROCESSING", "SENT"]) {
      const id = await insertOutbox(state);
      const before = await row(id);
      const r = await call(retryRoute.POST, "POST", `/api/v1/admin/outbox/${id}/retry`, { cookie: admin.cookie }, id);
      expect(r.status, state).toBe(409);
      expect(await row(id)).toEqual(before);
    }
    expect((await database.db.select().from(auditEvent)).length).toBe(auditBefore);
  });

  it("returns 404 for unknown or malformed ids and 403 for cross-origin retries", async () => {
    for (const id of [randomUUID(), "nope"]) expect((await call(retryRoute.POST, "POST", `/api/v1/admin/outbox/${id}/retry`, { cookie: admin.cookie }, id)).status).toBe(404);
    const failed = await insertOutbox("FAILED");
    const r = await call(retryRoute.POST, "POST", `/api/v1/admin/outbox/${failed}/retry`, { cookie: admin.cookie, origin: "https://evil.example" }, failed);
    expect(r.status).toBe(403);
    noStore(r);
    expect((await row(failed)).state).toBe("FAILED");
  });
});
