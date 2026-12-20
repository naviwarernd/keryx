import "server-only";
import { and, eq, gt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { idempotency, lead, rateLimitWindow } from "@/db/schema";

/** Atomic fixed-window counter. One statement, so concurrent requests never lose an increment. */
export async function incrementRateWindow(
  db: DbExecutor,
  w: { keyHmac: string; purpose: string; windowStart: Date; expiresAt: Date },
): Promise<number> {
  const rows = await db
    .insert(rateLimitWindow)
    .values({ keyHmac: w.keyHmac, purpose: w.purpose, windowStart: w.windowStart, count: 1, expiresAt: w.expiresAt })
    .onConflictDoUpdate({
      target: [rateLimitWindow.keyHmac, rateLimitWindow.purpose, rateLimitWindow.windowStart],
      set: { count: sql`${rateLimitWindow.count} + 1` },
    })
    .returning({ count: rateLimitWindow.count });
  return rows[0]!.count;
}

export type StoredIdempotency = { payloadHash: string; responseCode: number | null; responseJson: unknown };

export async function findIdempotency(db: DbExecutor, scope: string, key: string, now: Date): Promise<StoredIdempotency | null> {
  const rows = await db
    .select({ payloadHash: idempotency.payloadHash, responseCode: idempotency.responseCode, responseJson: idempotency.responseJson })
    .from(idempotency)
    .where(and(eq(idempotency.scope, scope), eq(idempotency.key, key), gt(idempotency.expiresAt, now)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Claims (scope, key) inside the caller's transaction. The unique index makes concurrent claimers wait
 * for the winner's commit; losers get null and must re-read. An expired record is taken over.
 */
export async function claimIdempotency(
  tx: DbExecutor,
  c: { scope: string; key: string; payloadHash: string; now: Date; expiresAt: Date },
): Promise<string | null> {
  const rows = await tx
    .insert(idempotency)
    .values({ scope: c.scope, key: c.key, payloadHash: c.payloadHash, expiresAt: c.expiresAt, createdAt: c.now })
    .onConflictDoUpdate({
      target: [idempotency.scope, idempotency.key],
      set: { payloadHash: c.payloadHash, responseCode: null, responseJson: null, expiresAt: c.expiresAt, createdAt: c.now },
      setWhere: sql`${idempotency.expiresAt} <= ${c.now}`,
    })
    .returning({ id: idempotency.id });
  return rows[0]?.id ?? null;
}

export async function completeIdempotency(tx: DbExecutor, id: string, responseCode: number, responseJson: unknown): Promise<void> {
  await tx.update(idempotency).set({ responseCode, responseJson }).where(eq(idempotency.id, id));
}

export type NewLead = Omit<typeof lead.$inferInsert, "id" | "reference">;

export const MAX_REFERENCE_ATTEMPTS = 5;

/** Inserts the lead with a random reference, retrying on a reference collision. */
export async function insertLead(
  tx: DbExecutor,
  values: NewLead,
  generateReference: () => string,
): Promise<{ id: string; reference: string }> {
  for (let attempt = 0; attempt < MAX_REFERENCE_ATTEMPTS; attempt++) {
    const reference = generateReference();
    const rows = await tx
      .insert(lead)
      .values({ ...values, reference })
      .onConflictDoNothing({ target: lead.reference })
      .returning({ id: lead.id, reference: lead.reference });
    if (rows[0]) return rows[0];
  }
  throw new Error("Could not allocate a unique lead reference");
}
