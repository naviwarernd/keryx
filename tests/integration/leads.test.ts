import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseEnv, type Env } from "../../src/lib/env";
import { createLead, type LeadDeps } from "../../src/modules/leads/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { insertPlacement, insertSite } from "./helpers/fixtures";

const SECRET = "r".repeat(40);
const ORIGIN = "https://keryx.example";
const envFor = (over: Record<string, string> = {}): Env =>
  parseEnv({
    APP_ENV: "development",
    APP_URL: ORIGIN,
    NEXT_PUBLIC_SITE_URL: ORIGIN,
    DATABASE_URL: "postgres://unused",
    ENABLE_PUBLIC_LEADS: "true",
    ENABLE_PUBLIC_INVENTORY: "true",
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
    RATE_LIMIT_HMAC_SECRET: SECRET,
    ...over,
  });

let database: TestDatabase;
let seq = 0;
const logs: string[] = [];

beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

const advertiser = (over: Record<string, unknown> = {}) => ({
  type: "ADVERTISER",
  name: "SYNTHETIC Applicant",
  organization: "SYNTHETIC Brand",
  email: "Synthetic.Applicant@Example.TEST",
  interest: "SCREEN",
  area: "Adenta",
  privacyAcknowledged: true,
  privacyVersion: "v1",
  captchaToken: "TEST_ONLY",
  ...over,
});

let ipCounter = 0;
const freshIp = () => `10.${(ipCounter >> 8) & 255}.${ipCounter & 255}.${(ipCounter++ >> 16) + 1}`;

function req(body: unknown, opts: { key?: string | null; ip?: string; origin?: string | null; raw?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-real-ip": opts.ip ?? freshIp() };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.key !== null) headers["idempotency-key"] = opts.key ?? `key-${++seq}-${Date.now()}`;
  return new Request(`${ORIGIN}/api/v1/leads`, { method: "POST", headers, body: opts.raw ?? JSON.stringify(body) });
}
const deps = (over: LeadDeps = {}): LeadDeps => ({
  env: () => envFor(),
  db: () => database.db,
  logSink: (l) => logs.push(l),
  ...over,
});
const count = async (table: string, where = "true") =>
  Number((await database.pool.query(`select count(*)::int as n from ${table} where ${where}`)).rows[0].n);

describe("POST /api/v1/leads service against PostgreSQL", () => {
  it("creates a lead, outbox row, audit event and idempotency record in one commit (201)", async () => {
    const res = await createLead(req(advertiser({ marketingOptIn: true, utm: { source: "launch" } })), deps());
    expect(res.status).toBe(201);
    const body = res.body as { data: { reference: string; received: boolean }; requestId: string };
    expect(body.data.reference).toMatch(/^KX-[A-Z0-9]{8}$/);
    expect(body.data.received).toBe(true);
    expect(body.requestId).toBeTruthy();
    expect(res.headers?.["cache-control"]).toBe("no-store");

    const rows = (await database.pool.query(`select * from lead where reference = $1`, [body.data.reference])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "ADVERTISER",
      state: "NEW",
      normalized_email: "synthetic.applicant@example.test",
      product_interest: "SCREEN",
      area: "Adenta",
      consent_version: "v1",
      utm_source: "launch",
    });
    expect(rows[0].marketing_opt_in_at).not.toBeNull();
    expect(rows[0].consent_ack_at).not.toBeNull();

    const ob = (await database.pool.query(`select * from outbox where resource_id = $1`, [rows[0].id])).rows;
    expect(ob).toHaveLength(2);
    expect(ob.find((o) => o.kind === "LEAD_CREATED")).toMatchObject({ recipient_type: "STAFF", state: "PENDING", event_key: `lead.created:${rows[0].id}` });
    expect(ob.find((o) => o.kind === "LEAD_ACK")).toMatchObject({ recipient_type: "REQUESTER", state: "PENDING", event_key: `lead.ack:${rows[0].id}` });
    const audit = (await database.pool.query(`select * from audit_event where entity_id = $1`, [rows[0].id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "lead.created", actor_type: "SYSTEM", request_id: body.requestId });
  });

  it("enqueues no acknowledgement when the lead has no email", async () => {
    const res = await createLead(req(advertiser({ email: undefined, phone: "+233200000001", organization: "SYNTHETIC Phone Only" })), deps());
    expect(res.status).toBe(201);
    const id = (await database.pool.query(`select id from lead where organization = 'SYNTHETIC Phone Only'`)).rows[0].id;
    const kinds = (await database.pool.query(`select kind from outbox where resource_id = $1`, [id])).rows.map((r) => r.kind);
    expect(kinds).toEqual(["LEAD_CREATED"]);
  });

  it("stores marketing opt-in as unset by default", async () => {
    const res = await createLead(req(advertiser()), deps());
    const ref = (res.body as { data: { reference: string } }).data.reference;
    const row = (await database.pool.query(`select marketing_opt_in_at from lead where reference = $1`, [ref])).rows[0];
    expect(row.marketing_opt_in_at).toBeNull();
  });

  it("creates a host lead", async () => {
    const res = await createLead(
      req({ type: "HOST", name: "SYNTHETIC Host", organization: "SYNTHETIC Venue", phone: "024 000 0000", hostType: "DISPLAY_HOST", venueCategory: "Cafe", area: "Osu", authority: "UNSURE", privacyAcknowledged: true, privacyVersion: "v1", captchaToken: "x" }),
      deps(),
    );
    expect(res.status).toBe(201);
    const ref = (res.body as { data: { reference: string } }).data.reference;
    const row = (await database.pool.query(`select * from lead where reference = $1`, [ref])).rows[0];
    expect(row).toMatchObject({ type: "HOST", phone_e164: "+233240000000", host_type: "DISPLAY_HOST", venue_category: "Cafe", authority_claim: "UNSURE" });
  });

  it("replays the same status and body for the same key and payload, with no extra rows", async () => {
    const key = "replay-key-0001";
    const before = await count("lead");
    const first = await createLead(req(advertiser(), { key }), deps());
    const second = await createLead(req(advertiser({ captchaToken: "A_DIFFERENT_TOKEN" }), { key }), deps({ verifyTurnstile: async () => { throw new Error("must not verify on replay"); } }));
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers?.["idempotent-replay"]).toBe("true");
    expect(await count("lead")).toBe(before + 1);
  });

  it("409 for the same key with a different payload", async () => {
    const key = "conflict-key-001";
    expect((await createLead(req(advertiser(), { key }), deps())).status).toBe(201);
    const res = await createLead(req(advertiser({ organization: "SYNTHETIC Other" }), { key }), deps());
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: "IDEMPOTENCY_CONFLICT" } });
  });

  it("concurrent requests with one key create exactly one lead and one outbox row per event", async () => {
    const key = "concurrent-key-1";
    const body = advertiser({ organization: "SYNTHETIC Concurrent Co" });
    const results = await Promise.all(Array.from({ length: 12 }, () => createLead(req(body, { key }), deps())));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const refs = new Set(results.map((r) => (r.body as { data: { reference: string } }).data.reference));
    expect(refs.size).toBe(1);
    expect(await count("lead", `organization = 'SYNTHETIC Concurrent Co'`)).toBe(1);
    const leadRow = (await database.pool.query(`select id from lead where organization = 'SYNTHETIC Concurrent Co'`)).rows[0];
    expect(await count("outbox", `resource_id = '${leadRow.id}'`)).toBe(2);
    expect(await count("audit_event", `entity_id = '${leadRow.id}'`)).toBe(1);
    expect(await count("idempotency", `key = '${key}'`)).toBe(1);
  });

  it("concurrent requests with one key and different payloads yield one lead and 409s", async () => {
    const key = "concurrent-key-2";
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => createLead(req(advertiser({ organization: `SYNTHETIC Race ${i}` }), { key }), deps())),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await count("lead", `organization like 'SYNTHETIC Race %'`)).toBe(1);
  });

  it("retries a reference collision with a new random reference", async () => {
    const first = await createLead(req(advertiser()), deps({ generateReference: () => "KX-COLLIDE2" }));
    expect(first.status).toBe(201);
    const refs = ["KX-COLLIDE2", "KX-COLLIDE2", "KX-FRESH234"];
    const second = await createLead(req(advertiser()), deps({ generateReference: () => refs.shift()! }));
    expect(second.status).toBe(201);
    expect((second.body as { data: { reference: string } }).data.reference).toBe("KX-FRESH234");
  });

  it("422 with field errors for invalid input, storing nothing", async () => {
    const before = await count("lead");
    const res = await createLead(req(advertiser({ email: undefined, name: "A", privacyAcknowledged: false })), deps());
    expect(res.status).toBe(422);
    const error = (res.body as { error: { code: string; fields: Record<string, string> } }).error;
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(Object.keys(error.fields)).toEqual(expect.arrayContaining(["name", "privacyAcknowledged"]));
    expect(await count("lead")).toBe(before);
  });

  it("422 when the Idempotency-Key header is missing or malformed", async () => {
    for (const key of [null, "short", "has spaces in it"]) {
      const res = await createLead(req(advertiser(), { key }), deps());
      expect(res.status).toBe(422);
      expect((res.body as { error: { fields: Record<string, string> } }).error.fields.idempotencyKey).toBeDefined();
    }
  });

  it("rejects a honeypot hit without storing or leaking a reason", async () => {
    const before = await count("lead");
    const res = await createLead(req(advertiser({ honeypot: "http://spam.example" })), deps());
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).not.toMatch(/honeypot/i);
    expect(await count("lead")).toBe(before);
  });

  it("treats non-string and overlong honeypot values as spam", async () => {
    const before = await count("lead");
    for (const honeypot of [42, { a: 1 }, ["x"], true, "x".repeat(501)]) {
      const res = await createLead(req(advertiser({ honeypot })), deps());
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).not.toMatch(/honeypot/i);
    }
    expect(await count("lead")).toBe(before);
  });

  it("rejects a failed Turnstile check with 422 and a failing provider with 503 (fail closed)", async () => {
    const before = await count("lead");
    const rejected = await createLead(req(advertiser()), deps({ verifyTurnstile: async () => false }));
    expect(rejected.status).toBe(422);
    expect((rejected.body as { error: { fields: Record<string, string> } }).error.fields.captchaToken).toBeDefined();
    const { TurnstileUnavailableError } = await import("../../src/lib/turnstile");
    const down = await createLead(req(advertiser()), deps({ verifyTurnstile: async () => { throw new TurnstileUnavailableError(); } }));
    expect(down.status).toBe(503);
    expect(await count("lead")).toBe(before);
  });

  it("rate limits per source: 5 per 15 minutes by default, then 429 with Retry-After", async () => {
    const ip = "203.0.113.50";
    const fixed = new Date("2030-01-01T10:07:30.000Z");
    const statuses: number[] = [];
    let last;
    for (let i = 0; i < 7; i++) {
      last = await createLead(req(advertiser(), { ip }), deps({ now: () => fixed }));
      statuses.push(last.status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429]);
    // Window is 10:00 to 10:15, so 7m30s remain.
    expect(last!.headers?.["retry-after"]).toBe("450");
    expect(last!.body).toMatchObject({ error: { code: "RATE_LIMITED" } });
    // A different source is unaffected, and the next window is open again.
    expect((await createLead(req(advertiser(), { ip: "203.0.113.51" }), deps({ now: () => fixed }))).status).toBe(201);
    expect((await createLead(req(advertiser(), { ip }), deps({ now: () => new Date("2030-01-01T10:15:00.000Z") }))).status).toBe(201);
  });

  it("enforces the daily limit of 20 across windows", async () => {
    const ip = "203.0.113.60";
    const day = Date.parse("2030-02-01T00:00:00.000Z");
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) {
      // Spread over distinct 15 minute windows so only the daily rule can trip.
      const at = new Date(day + i * 15 * 60 * 1000);
      statuses.push((await createLead(req(advertiser(), { ip }), deps({ now: () => at }))).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 201)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429]);
  });

  it("stores only an HMAC of the source, never the raw address", async () => {
    const ip = "198.51.100.77";
    await createLead(req(advertiser(), { ip }), deps());
    const rows = (await database.pool.query(`select * from rate_limit_window`)).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(ip);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.key_hmac))).toBe(true);
    // The spoofable forwarded header is ignored.
    const spoof = new Request(`${ORIGIN}/api/v1/leads`, { method: "POST", headers: { origin: ORIGIN, "idempotency-key": "spoof-key-0001", "x-forwarded-for": "1.1.1.1", "x-real-ip": "198.51.100.78" }, body: JSON.stringify(advertiser()) });
    expect((await createLead(spoof, deps())).status).toBe(201);
  });

  it("concurrent increments never lose a count", async () => {
    const ip = "203.0.113.70";
    const fixed = new Date("2030-03-01T00:00:00.000Z");
    await Promise.all(Array.from({ length: 10 }, () => createLead(req(advertiser(), { ip }), deps({ now: () => fixed }))));
    const n = Number((await database.pool.query(`select max(count)::int n from rate_limit_window where purpose = 'lead:15m' and window_start = $1`, [new Date("2030-03-01T00:00:00.000Z")])).rows[0].n);
    expect(n).toBe(10);
  });

  it("re-validates placementId against the public catalog gate", async () => {
    const siteId = await insertSite(database.pool);
    await database.pool.query(`update site set state = 'READY', published_at = now(), area = 'Osu' where id = $1`, [siteId]);
    const good = await insertPlacement(database.pool, siteId, { state: "READY", published_at: new Date().toISOString(), readiness_verified_at: new Date().toISOString(), readiness_valid_until: new Date(Date.now() + 86_400_000).toISOString(), width_mm: 3000, height_mm: 2000 });
    const stale = await insertPlacement(database.pool, siteId, { state: "READY", published_at: new Date().toISOString(), readiness_verified_at: new Date().toISOString(), readiness_valid_until: new Date(Date.now() - 86_400_000).toISOString(), width_mm: 3000, height_mm: 2000 });
    const draft = await insertPlacement(database.pool, siteId);

    const okRes = await createLead(req(advertiser({ area: undefined, placementId: good })), deps());
    expect(okRes.status).toBe(201);
    const ref = (okRes.body as { data: { reference: string } }).data.reference;
    const row = (await database.pool.query(`select placement_id, area from lead where reference = $1`, [ref])).rows[0];
    expect(row).toMatchObject({ placement_id: good, area: "Osu" });

    for (const id of [stale, draft, "5b3f8f0e-8c6a-4a52-9d0a-0a2d1c2f9b11"]) {
      const res = await createLead(req(advertiser({ placementId: id })), deps());
      expect(res.status).toBe(422);
      expect((res.body as { error: { fields: Record<string, string> } }).error.fields.placementId).toMatch(/no longer available/);
    }
    const off = await createLead(req(advertiser({ placementId: good })), deps({ env: () => envFor({ ENABLE_PUBLIC_INVENTORY: "false" }) }));
    expect(off.status).toBe(422);
  });

  it("returns 503 when the database is down and persists nothing", async () => {
    const { Pool } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const schema = await import("../../src/db/schema");
    const dead = new Pool({ connectionString: database.url.replace(/\/[^/]+$/, "/keryx_missing_db"), max: 1, connectionTimeoutMillis: 2000 });
    dead.on("error", () => undefined);
    const res = await createLead(req(advertiser()), deps({ db: () => drizzle(dead, { schema }) }));
    await dead.end().catch(() => undefined);
    expect(res.status).toBe(503);
    expect(res.headers?.["retry-after"]).toBeDefined();
    expect(JSON.stringify(res.body)).not.toMatch(/keryx_missing_db|ECONN|password|postgres/i);
  });

  it("rolls back everything when a later step in the transaction fails", async () => {
    const before = { lead: await count("lead"), outbox: await count("outbox"), audit: await count("audit_event"), idem: await count("idempotency") };
    // Force the audit insert to fail via a temporary constraint on a throwaway basis.
    await database.pool.query(`alter table audit_event add constraint tmp_block_lead_created check (action <> 'lead.created') not valid`);
    try {
      const res = await createLead(req(advertiser({ organization: "SYNTHETIC Rollback" })), deps());
      expect(res.status).toBe(503);
    } finally {
      await database.pool.query(`alter table audit_event drop constraint tmp_block_lead_created`);
    }
    expect({ lead: await count("lead"), outbox: await count("outbox"), audit: await count("audit_event"), idem: await count("idempotency") }).toEqual(before);
    expect(await count("lead", `organization = 'SYNTHETIC Rollback'`)).toBe(0);
  });

  it("403 for an untrusted origin, 400 for bad JSON, 413 for oversize, 503 when disabled", async () => {
    expect((await createLead(req(advertiser(), { origin: "https://evil.example" }), deps())).status).toBe(403);
    expect((await createLead(req(null, { raw: "{oops" }), deps())).status).toBe(400);
    expect((await createLead(req(null, { raw: JSON.stringify({ brief: "x".repeat(17_000) }) }), deps())).status).toBe(413);
    expect((await createLead(req(advertiser()), deps({ env: () => envFor({ ENABLE_PUBLIC_LEADS: "false" }) }))).status).toBe(503);
  });

  it("keeps PII out of audit metadata, outbox, rate rows, idempotency rows and logs", async () => {
    const piiBody = advertiser({ name: "SYNTHETIC Zed Quartz", email: "zed.quartz@pii-check.test", organization: "SYNTHETIC PiiCo", brief: "private brief text 12345" });
    const ip = "192.0.2.99";
    const res = await createLead(req(piiBody, { ip }), deps());
    expect(res.status).toBe(201);
    const dump = JSON.stringify({
      audit: (await database.pool.query(`select * from audit_event`)).rows,
      outbox: (await database.pool.query(`select * from outbox`)).rows,
      rate: (await database.pool.query(`select * from rate_limit_window`)).rows,
      idem: (await database.pool.query(`select * from idempotency`)).rows.map((r) => ({ ...r, response_json: r.response_json })),
      logs,
    });
    for (const needle of ["Zed Quartz", "zed.quartz", "pii-check.test", "PiiCo", "private brief", ip, "TEST_ONLY"]) {
      expect(dump, needle).not.toContain(needle);
    }
  });
});

describe("route handler", () => {
  it("exposes POST only, on the Node runtime", async () => {
    vi.resetModules();
    const route = await import("../../src/app/api/v1/leads/route");
    expect(route.runtime).toBe("nodejs");
    expect(route.dynamic).toBe("force-dynamic");
    expect(Object.keys(route).filter((k) => /^(GET|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(k))).toEqual([]);
    expect(typeof route.POST).toBe("function");
  });

  it("answers 503 with a JSON error when the flag is off in the real environment", async () => {
    vi.resetModules();
    const saved = { ...process.env };
    process.env.ENABLE_PUBLIC_LEADS = "false";
    try {
      const route = await import("../../src/app/api/v1/leads/route");
      const res = await route.POST(req(advertiser()));
      expect(res.status).toBe(503);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect(res.headers.get("x-request-id")).toBeTruthy();
      expect(await res.json()).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });
    } finally {
      process.env = saved;
    }
  });

  it("serves a real request end to end through the Route Handler", async () => {
    vi.resetModules();
    const saved = { ...process.env };
    Object.assign(process.env, {
      APP_ENV: "development",
      APP_URL: ORIGIN,
      NEXT_PUBLIC_SITE_URL: ORIGIN,
      DATABASE_URL: database.url,
      ENABLE_PUBLIC_LEADS: "true",
      TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      RATE_LIMIT_HMAC_SECRET: SECRET,
    });
    try {
      const route = await import("../../src/app/api/v1/leads/route");
      const res = await route.POST(req(advertiser({ organization: "SYNTHETIC Route Co" })));
      expect(res.status).toBe(201);
      const json = (await res.json()) as { data: { reference: string } };
      expect(json.data.reference).toMatch(/^KX-/);
      expect(await count("lead", `organization = 'SYNTHETIC Route Co'`)).toBe(1);
      const { closeDb } = await import("../../src/db/client");
      await closeDb();
    } finally {
      process.env = saved;
    }
  });
});
