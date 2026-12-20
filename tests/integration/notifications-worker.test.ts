import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../src/db/client";
import { enqueueOutbox } from "../../src/modules/notifications/repo";
import { EmailSendError, type EmailAdapter, type EmailMessage } from "../../src/modules/notifications/email/types";
import { backoffMs, claimBatch, MAX_ATTEMPTS, processForResource, processOutbox } from "../../src/modules/notifications/worker";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { insertLead } from "./helpers/fixtures";

let database: TestDatabase;
let db: Database;
const T0 = new Date("2030-01-01T00:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

beforeAll(async () => {
  database = await createMigratedDatabase();
  db = database.db as unknown as Database;
});
afterAll(async () => {
  await database.drop();
});

async function seedRows(n: number, kind = "LEAD_CREATED", recipientType = "STAFF") {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const l = await insertLead(database.pool, { brief: "SYNTHETIC private brief text" });
    await database.pool.query(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type, next_attempt_at) VALUES ($1,$2,$3,$4,$5)`, [`${kind}:${l.id}`, kind, l.id, recipientType, T0]);
    ids.push(l.id);
  }
  return ids;
}
const outboxRow = async (resourceId: string) => (await database.pool.query(`SELECT * FROM outbox WHERE resource_id = $1`, [resourceId])).rows[0];
const clear = () => database.pool.query(`DELETE FROM outbox`);

class RecordingAdapter implements EmailAdapter {
  readonly kind = "log" as const;
  sent: EmailMessage[] = [];
  async send(m: EmailMessage) {
    this.sent.push(m);
    return { id: `msg_${m.idempotencyKey}` };
  }
}
const failing = (code: "PROVIDER_ERROR" | "PROVIDER_REJECTED" = "PROVIDER_ERROR"): EmailAdapter => ({
  kind: "log",
  send: async () => {
    throw new EmailSendError(code, code === "PROVIDER_REJECTED");
  },
});
const opts = (now: Date, extra = {}) => ({ now, ownerTo: "owner@example.test", appUrl: "https://app.test", ...extra });

describe("claim", () => {
  it("is exclusive across concurrent claimers", async () => {
    await clear();
    await seedRows(20);
    const batches = await Promise.all([1, 2, 3, 4].map(() => claimBatch(db, { now: T0, limit: 10 })));
    const ids = batches.flat().map((i) => i.id);
    expect(ids).toHaveLength(20);
    expect(new Set(ids).size).toBe(20);
    const rows = (await database.pool.query(`SELECT state, attempt_count, lease_until FROM outbox`)).rows;
    expect(rows.every((r) => r.state === "PROCESSING" && r.attempt_count === 1 && r.lease_until)).toBe(true);
  });

  it("does not claim rows that are not yet due", async () => {
    await clear();
    const [id] = await seedRows(1);
    await database.pool.query(`UPDATE outbox SET next_attempt_at = $1`, [at(60_000)]);
    expect(await claimBatch(db, { now: T0, limit: 10 })).toHaveLength(0);
    expect(await claimBatch(db, { now: at(60_000), limit: 10 })).toHaveLength(1);
    expect((await outboxRow(id!)).state).toBe("PROCESSING");
  });
});

describe("sending", () => {
  it("two workers never send the same row twice", async () => {
    await clear();
    await seedRows(12);
    const adapter = new RecordingAdapter();
    const results = await Promise.all([processOutbox(db, adapter, opts(T0, { limit: 12 })), processOutbox(db, adapter, opts(T0, { limit: 12 }))]);
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(12);
    expect(adapter.sent).toHaveLength(12);
    expect(new Set(adapter.sent.map((m) => m.idempotencyKey)).size).toBe(12);
    const rows = (await database.pool.query(`SELECT state, provider_message_id, lease_until FROM outbox`)).rows;
    expect(rows.every((r) => r.state === "SENT" && r.provider_message_id && r.lease_until === null)).toBe(true);
  });

  it("sends the owner mail to the configured mailbox and the acknowledgement to the lead, without the brief", async () => {
    await clear();
    const [owner] = await seedRows(1, "LEAD_CREATED", "STAFF");
    const [ack] = await seedRows(1, "LEAD_ACK", "REQUESTER");
    const adapter = new RecordingAdapter();
    expect(await processOutbox(db, adapter, opts(T0))).toMatchObject({ claimed: 2, sent: 2 });
    const tos = adapter.sent.map((m) => m.to).sort();
    expect(tos).toEqual(["owner@example.test", "t@example.test"]);
    for (const m of adapter.sent) expect(`${m.subject}${m.text}${m.html}`).not.toMatch(/private brief|SYNTHETIC Org/);
    expect((await outboxRow(owner!)).state).toBe("SENT");
    expect((await outboxRow(ack!)).state).toBe("SENT");
  });

  it("processForResource only handles that lead", async () => {
    await clear();
    const [a, b] = await seedRows(2);
    const adapter = new RecordingAdapter();
    expect(await processForResource(db, adapter, a!, opts(T0))).toMatchObject({ claimed: 1, sent: 1 });
    expect((await outboxRow(b!)).state).toBe("PENDING");
  });

  it("a provider failure keeps the lead and leaves the row retryable with backoff", async () => {
    await clear();
    const [id] = await seedRows(1);
    expect(await processOutbox(db, failing(), opts(T0))).toMatchObject({ retried: 1, sent: 0 });
    const row = await outboxRow(id!);
    expect(row).toMatchObject({ state: "PENDING", attempt_count: 1, last_error_code: "PROVIDER_ERROR", lease_until: null });
    expect(new Date(row.next_attempt_at).getTime()).toBe(at(backoffMs(1)).getTime());
    expect((await database.pool.query(`SELECT 1 FROM lead WHERE id = $1`, [id])).rowCount).toBe(1);
    expect(await processOutbox(db, new RecordingAdapter(), opts(at(1000)))).toMatchObject({ claimed: 0 });
    const adapter = new RecordingAdapter();
    expect(await processOutbox(db, adapter, opts(at(backoffMs(1))))).toMatchObject({ sent: 1 });
    expect((await outboxRow(id!)).last_error_code).toBeNull();
  });

  it("dead-letters to FAILED after the maximum attempts", async () => {
    await clear();
    const [id] = await seedRows(1);
    let now = T0;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const r = await processOutbox(db, failing(), opts(now));
      expect(r.claimed).toBe(1);
      now = at(backoffMs(attempt) + now.getTime() - T0.getTime());
    }
    expect(await outboxRow(id!)).toMatchObject({ state: "FAILED", attempt_count: MAX_ATTEMPTS, last_error_code: "PROVIDER_ERROR" });
    expect(await processOutbox(db, new RecordingAdapter(), opts(at(10 * 3_600_000)))).toMatchObject({ claimed: 0 });
  });

  it("fails permanent errors and missing recipients immediately", async () => {
    await clear();
    const [rejected] = await seedRows(1);
    expect(await processOutbox(db, failing("PROVIDER_REJECTED"), opts(T0))).toMatchObject({ failed: 1 });
    expect(await outboxRow(rejected!)).toMatchObject({ state: "FAILED", last_error_code: "PROVIDER_REJECTED" });
    await clear();
    const noEmail = await insertLead(database.pool, { normalized_email: null, phone_e164: "+15550100" });
    await database.pool.query(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type, next_attempt_at) VALUES ($1,'LEAD_ACK',$2,'REQUESTER',$3)`, ["ack:x", noEmail.id, T0]);
    expect(await processOutbox(db, new RecordingAdapter(), opts(T0))).toMatchObject({ failed: 1 });
    expect(await outboxRow(noEmail.id)).toMatchObject({ state: "FAILED", last_error_code: "NO_RECIPIENT" });
  });

  it("stores only safe codes for unexpected errors", async () => {
    await clear();
    const [id] = await seedRows(1);
    const leaky: EmailAdapter = { kind: "log", send: async () => { throw new Error("secret detail to t@example.test"); } };
    await processOutbox(db, leaky, opts(T0));
    expect((await outboxRow(id!)).last_error_code).toBe("UNKNOWN_ERROR");
  });
});

describe("leases", () => {
  it("recovers a row whose lease expired and counts the attempt", async () => {
    await clear();
    const [id] = await seedRows(1);
    expect(await claimBatch(db, { now: T0, limit: 1, leaseMs: 1000 })).toHaveLength(1);
    expect(await claimBatch(db, { now: at(500), limit: 1, leaseMs: 1000 })).toHaveLength(0);
    const adapter = new RecordingAdapter();
    expect(await processOutbox(db, adapter, opts(at(5000)))).toMatchObject({ sent: 1 });
    expect(await outboxRow(id!)).toMatchObject({ state: "SENT", attempt_count: 2 });
  });

  it("dead-letters a crash-looping row instead of claiming it forever", async () => {
    await clear();
    const [id] = await seedRows(1);
    await database.pool.query(`UPDATE outbox SET state='PROCESSING', attempt_count=$1, lease_until=$2`, [MAX_ATTEMPTS, T0]);
    expect(await claimBatch(db, { now: at(1000), limit: 1 })).toHaveLength(0);
    expect(await outboxRow(id!)).toMatchObject({ state: "FAILED", last_error_code: "LEASE_EXPIRED" });
  });

  it("a late worker cannot overwrite the result of the worker that took over", async () => {
    await clear();
    const [id] = await seedRows(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: EmailAdapter = { kind: "log", send: async () => { await gate; throw new EmailSendError("PROVIDER_ERROR"); } };
    const late = processOutbox(db, slow, opts(T0, { leaseMs: 1000 }));
    await new Promise((r) => setTimeout(r, 200));
    const fast = new RecordingAdapter();
    expect(await processOutbox(db, fast, opts(at(10_000)))).toMatchObject({ sent: 1 });
    release();
    expect(await late).toMatchObject({ leaseLost: 1, sent: 0, retried: 0 });
    expect(await outboxRow(id!)).toMatchObject({ state: "SENT", provider_message_id: `msg_LEAD_CREATED:${id}`, last_error_code: null });
  });
});

describe("enqueue and logging", () => {
  it("ignores a duplicate event_key", async () => {
    await clear();
    const item = { eventKey: `lead.created:${randomUUID()}`, kind: "LEAD_CREATED", resourceId: randomUUID(), recipientType: "STAFF" };
    expect(await enqueueOutbox(db, item)).toBe(true);
    expect(await enqueueOutbox(db, item)).toBe(false);
    expect((await database.pool.query(`SELECT count(*)::int AS n FROM outbox`)).rows[0].n).toBe(1);
  });

  it("emits no personal data in logs, on success or failure", async () => {
    await clear();
    const l = await insertLead(database.pool, { name: "Zelda Pii Person", normalized_email: "zelda.pii@example.test", brief: "PII brief words" });
    await database.pool.query(`INSERT INTO outbox (event_key, kind, resource_id, recipient_type, next_attempt_at) VALUES ('p1','LEAD_ACK',$1,'REQUESTER',$2),('p2','LEAD_CREATED',$1,'STAFF',$2)`, [l.id, T0]);
    const lines: string[] = [];
    await processOutbox(db, failing(), opts(T0, { sink: (x: string) => lines.push(x) }));
    await processOutbox(db, new RecordingAdapter(), opts(at(backoffMs(1)), { sink: (x: string) => lines.push(x) }));
    expect(lines.length).toBeGreaterThanOrEqual(4);
    const text = lines.join("\n");
    expect(text).not.toMatch(/zelda|pii|example\.test|owner@|brief|SYNTHETIC/i);
    expect(text).toContain("outbox.sent");
  });
});
