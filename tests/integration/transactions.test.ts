import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { idempotency, lead, rateLimitWindow } from "../../src/db/schema";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { randomReference } from "./helpers/fixtures";

let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

const newLead = () => ({
  reference: randomReference(),
  type: "ADVERTISER" as const,
  name: "SYNTHETIC",
  organization: "SYNTHETIC",
  normalizedEmail: "tx@example.test",
  consentVersion: "v-test",
  consentAckAt: new Date(),
});

describe("transactions through the pool", () => {
  it("commits an interactive transaction", async () => {
    const values = newLead();
    await database.db.transaction(async (tx) => {
      await tx.insert(lead).values(values);
      const inside = await tx.select().from(lead).where(eq(lead.reference, values.reference));
      expect(inside).toHaveLength(1);
    });
    expect(await database.db.select().from(lead).where(eq(lead.reference, values.reference))).toHaveLength(1);
  });

  it("rolls back when the callback throws", async () => {
    const values = newLead();
    await expect(
      database.db.transaction(async (tx) => {
        await tx.insert(lead).values(values);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await database.db.select().from(lead).where(eq(lead.reference, values.reference))).toHaveLength(0);
  });

  it("rolls back every statement when a later statement violates a constraint", async () => {
    const values = newLead();
    await expect(
      database.db.transaction(async (tx) => {
        await tx.insert(lead).values(values);
        await tx.insert(lead).values({ ...newLead(), normalizedEmail: null, phoneE164: null });
      }),
    ).rejects.toThrow();
    expect(await database.db.select().from(lead).where(eq(lead.reference, values.reference))).toHaveLength(0);
  });
});

describe("concurrency", () => {
  it("atomic rate-limit upsert counts every concurrent request in one row", async () => {
    const windowStart = new Date("2030-01-01T00:00:00Z");
    const hit = () =>
      database.db
        .insert(rateLimitWindow)
        .values({ keyHmac: "hmac-1", purpose: "lead", windowStart, expiresAt: new Date("2030-01-01T00:15:00Z"), count: 1 })
        .onConflictDoUpdate({
          target: [rateLimitWindow.keyHmac, rateLimitWindow.purpose, rateLimitWindow.windowStart],
          set: { count: sql`${rateLimitWindow.count} + 1` },
        })
        .returning({ count: rateLimitWindow.count });
    const results = await Promise.all(Array.from({ length: 20 }, hit));
    expect(results.map((r) => r[0]!.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const rows = await database.db.select().from(rateLimitWindow).where(eq(rateLimitWindow.keyHmac, "hmac-1"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(20);
  });

  it("concurrent duplicate idempotency inserts leave exactly one row and one winner", async () => {
    const attempt = () =>
      database.db
        .insert(idempotency)
        .values({ scope: "leads", key: "same-key", payloadHash: "abc", expiresAt: new Date(Date.now() + 48 * 3600_000) })
        .onConflictDoNothing({ target: [idempotency.scope, idempotency.key] })
        .returning({ id: idempotency.id });
    const results = await Promise.all(Array.from({ length: 10 }, attempt));
    expect(results.filter((r) => r.length === 1)).toHaveLength(1);
    expect(await database.db.select().from(idempotency).where(eq(idempotency.key, "same-key"))).toHaveLength(1);
  });
});
