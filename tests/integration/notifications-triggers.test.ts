import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv, makeStaff, type TestStaff } from "./helpers/admin";
import { insertLead } from "./helpers/fixtures";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});
vi.mock("../../src/lib/env", async () => {
  const actual = await vi.importActual<typeof import("../../src/lib/env")>("../../src/lib/env");
  return { ...actual, getEnv: () => actual.parseEnv(process.env) };
});

const afterCallbacks: Array<() => unknown> = [];
let afterThrows = false;
vi.mock("next/server", () => ({
  after: (cb: () => unknown) => {
    if (afterThrows) throw new Error("after unavailable");
    afterCallbacks.push(cb);
  },
}));
const createLeadMock = vi.fn();
vi.mock("../../src/modules/leads/service", () => ({ createLead: (...a: unknown[]) => createLeadMock(...a) }));
let actionStaff: { userId: string };
vi.mock("../../src/app/admin/staff", () => ({ requirePageStaff: async () => actionStaff }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

import * as cron from "../../src/app/api/cron/outbox/route";
import * as leadsRoute from "../../src/app/api/v1/leads/route";
import { retryOutboxAction } from "../../src/app/admin/leads/actions";
import { retryOutbox } from "../../src/modules/notifications/admin-service";

let database: TestDatabase;
let admin: TestStaff;
const SECRET = "c".repeat(40);
const db = () => database.db as never;
const row = async (id: string) => (await database.pool.query(`SELECT * FROM outbox WHERE id = $1`, [id])).rows[0];
const clear = () => database.pool.query(`DELETE FROM outbox`);
const cronReq = (auth?: string) => new Request("http://localhost:3000/api/cron/outbox", { headers: auth ? { authorization: auth } : {} });

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  admin = await makeStaff(database);
  actionStaff = { userId: admin.id };
});
afterAll(async () => {
  await closeAppDb();
  await database.drop();
});
beforeEach(() => {
  delete process.env.CRON_SECRET;
  process.env.EMAIL_MODE = "log";
  process.env.LEAD_NOTIFICATION_TO = "owner@example.test";
  afterCallbacks.length = 0;
  afterThrows = false;
});

async function dueRows(n: number) {
  for (let i = 0; i < n; i++) {
    const l = await insertLead(database.pool);
    await database.pool.query(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type, next_attempt_at) VALUES ($1,'LEAD_CREATED',$2,'STAFF', now() - interval '1 minute')`, [`lead.created:${l.id}`, l.id]);
  }
}

describe("GET /api/cron/outbox", () => {
  it("is 404 when CRON_SECRET is not set, even with a bearer token", async () => {
    const r = await cron.GET(cronReq(`Bearer ${SECRET}`));
    expect(r.status).toBe(404);
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("is 401 for missing, wrong, differently sized and non-bearer credentials, without touching the outbox", async () => {
    process.env.CRON_SECRET = SECRET;
    await clear();
    await dueRows(1);
    for (const auth of [undefined, "Bearer wrong", `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`, SECRET, "Bearer ", "bearer " + SECRET]) {
      const r = await cron.GET(cronReq(auth));
      expect(r.status, String(auth)).toBe(401);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect((await database.pool.query(`SELECT count(*)::int n FROM outbox WHERE state = 'PENDING'`)).rows[0].n).toBe(1);
  });

  it("is 200 with counts only and processes a bounded batch", async () => {
    process.env.CRON_SECRET = SECRET;
    await clear();
    await dueRows(cron.CRON_BATCH_LIMIT + 5);
    const r = await cron.GET(cronReq(`Bearer ${SECRET}`));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const body = await r.json();
    expect(Object.keys(body).sort()).toEqual(["claimed", "failed", "leaseLost", "retried", "sent"]);
    expect(body.claimed).toBe(cron.CRON_BATCH_LIMIT);
    expect(body.sent).toBe(cron.CRON_BATCH_LIMIT);
    expect((await database.pool.query(`SELECT count(*)::int n FROM outbox WHERE state = 'PENDING'`)).rows[0].n).toBe(5);
    expect(cron.runtime).toBe("nodejs");
  });
});

describe("POST /api/v1/leads delivery trigger", () => {
  const created = () => ({ status: 201, body: { data: { reference: "KX-AAAAAAAA", received: true } }, headers: { "cache-control": "no-store" }, leadId: randomUUID() });
  const post = () => leadsRoute.POST(new Request("http://localhost:3000/api/v1/leads", { method: "POST" }));

  it("returns 201 and never throws when the adapter cannot be built or throws", async () => {
    process.env.EMAIL_MODE = "resend";
    delete process.env.RESEND_API_KEY;
    createLeadMock.mockResolvedValue(created());
    const r = await post();
    expect(r.status).toBe(201);
    expect(afterCallbacks).toHaveLength(1);
    await expect(Promise.resolve(afterCallbacks[0]!())).resolves.toBeNull();
  });

  it("returns 201 even if after() itself throws, and schedules nothing for non-201 results", async () => {
    createLeadMock.mockResolvedValue(created());
    afterThrows = true;
    expect((await post()).status).toBe(201);
    afterThrows = false;
    createLeadMock.mockResolvedValue({ status: 422, body: { error: {} }, headers: {} });
    expect((await post()).status).toBe(422);
    expect(afterCallbacks).toHaveLength(0);
  });
});

describe("retry rules", () => {
  async function insert(state: string, o: { lease?: "live" | "expired"; attempts?: number; next?: string; resourceId?: string } = {}) {
    const lease = o.lease === "live" ? new Date(Date.now() + 60_000) : o.lease === "expired" ? new Date(Date.now() - 60_000) : null;
    const r = await database.pool.query<{ id: string }>(
      `INSERT INTO outbox (event_key, kind, resource_id, recipient_type, state, next_attempt_at, lease_until, attempt_count)
       VALUES ($1,'LEAD_CREATED',$2,'STAFF',$3,COALESCE($4::timestamptz, now()),$5,$6) RETURNING id`,
      [`k:${randomUUID()}`, o.resourceId ?? randomUUID(), state, o.next ?? null, lease, o.attempts ?? 0],
    );
    return r.rows[0]!.id;
  }

  it("never clears a live lease and leaves the row untouched", async () => {
    for (const state of ["FAILED", "PENDING"]) {
      const id = await insert(state, { lease: "live", next: new Date(Date.now() - 3_600_000).toISOString() });
      const before = await row(id);
      await expect(retryOutbox(db(), { userId: admin.id }, id)).rejects.toMatchObject({ code: "NOT_RETRYABLE" });
      expect(await row(id)).toEqual(before);
    }
  });

  it("re-queues FAILED with an expired lease and resets attempt_count for a full budget", async () => {
    const id = await insert("FAILED", { lease: "expired", attempts: 5 });
    await retryOutbox(db(), { userId: admin.id }, id);
    expect(await row(id)).toMatchObject({ state: "PENDING", lease_until: null, attempt_count: 0 });
  });

  it("rejects a retry whose outbox row belongs to a different lead", async () => {
    const mine = await insertLead(database.pool);
    const other = await insertLead(database.pool);
    const id = await insert("FAILED", { resourceId: other.id });
    const form = new FormData();
    form.set("leadId", mine.id);
    form.set("outboxId", id);
    await expect(retryOutboxAction(form)).rejects.toThrow("NEXT_NOT_FOUND");
    expect((await row(id)).state).toBe("FAILED");
  });

  it("re-queues and then delivers for the viewed lead", async () => {
    const lead = await insertLead(database.pool);
    const id = await insert("FAILED", { resourceId: lead.id, attempts: 5 });
    const form = new FormData();
    form.set("leadId", lead.id);
    form.set("outboxId", id);
    await expect(retryOutboxAction(form)).rejects.toThrow(`NEXT_REDIRECT:/admin/leads/${lead.id}?notice=retried`);
    expect(await row(id)).toMatchObject({ state: "SENT", attempt_count: 1 });
  });
});
