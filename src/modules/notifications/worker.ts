import "server-only";
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { lead, outbox } from "@/db/schema";
import { logEvent, type LogSink } from "@/lib/logger";
import { EmailSendError, type EmailAdapter, type EmailErrorCode } from "./email/types";
import { renderAcknowledgement, renderOwnerNotification, type RenderedEmail } from "./templates";

export const MAX_ATTEMPTS = 5;
export const LEASE_MS = 2 * 60 * 1000;
export const BACKOFF_BASE_MS = 60 * 1000;
export const BACKOFF_MAX_MS = 60 * 60 * 1000;
export const DEFAULT_BATCH = 10;

/** Delay before the next try after `attempt` (1-based) failed: 1m, 2m, 4m, 8m, capped at 1h. */
export function backoffMs(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt));
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (n - 1));
}

export interface ClaimedItem {
  id: string;
  eventKey: string;
  kind: string;
  resourceId: string;
  recipientType: string;
  attemptCount: number;
  leaseUntil: Date;
}

export interface WorkerOptions {
  limit?: number;
  now?: Date;
  leaseMs?: number;
  /** Owner mailbox (LEAD_NOTIFICATION_TO). Resolved at send time, never stored in the outbox. */
  ownerTo?: string;
  appUrl?: string;
  sink?: LogSink;
}

export interface ProcessResult {
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  leaseLost: number;
}

const iso = (d: Date) => d.toISOString();

/**
 * Atomically claims due rows in one short statement (no transaction is held afterwards, so no
 * network call ever runs inside one). Rows whose lease expired are recovered. Rows that already
 * used every attempt and are stuck in PROCESSING are dead-lettered instead of claimed again.
 */
export async function claimBatch(
  db: Database,
  opts: { now: Date; limit: number; leaseMs?: number; resourceId?: string },
): Promise<ClaimedItem[]> {
  const leaseUntil = new Date(opts.now.getTime() + (opts.leaseMs ?? LEASE_MS));
  await db.execute(sql`
    UPDATE outbox SET state = 'FAILED', lease_until = NULL, last_error_code = 'LEASE_EXPIRED', updated_at = ${iso(opts.now)}::timestamptz
    WHERE state = 'PROCESSING' AND lease_until < ${iso(opts.now)}::timestamptz AND attempt_count >= ${MAX_ATTEMPTS}
      ${opts.resourceId ? sql`AND resource_id = ${opts.resourceId}` : sql``}`);
  const result = await db.execute<{
    id: string;
    event_key: string;
    kind: string;
    resource_id: string;
    recipient_type: string;
    attempt_count: number;
    lease_until: string | Date;
  }>(sql`
    UPDATE outbox SET state = 'PROCESSING', attempt_count = attempt_count + 1,
      lease_until = ${iso(leaseUntil)}::timestamptz, updated_at = ${iso(opts.now)}::timestamptz
    WHERE id IN (
      SELECT id FROM outbox
      WHERE ((state = 'PENDING' AND next_attempt_at <= ${iso(opts.now)}::timestamptz)
          OR (state = 'PROCESSING' AND lease_until < ${iso(opts.now)}::timestamptz AND attempt_count < ${MAX_ATTEMPTS}))
        ${opts.resourceId ? sql`AND resource_id = ${opts.resourceId}` : sql``}
      ORDER BY next_attempt_at, id
      LIMIT ${opts.limit}
      FOR UPDATE SKIP LOCKED)
    RETURNING id, event_key, kind, resource_id, recipient_type, attempt_count, lease_until`);
  return result.rows.map((r) => ({
    id: r.id,
    eventKey: r.event_key,
    kind: r.kind,
    resourceId: r.resource_id,
    recipientType: r.recipient_type,
    attemptCount: r.attempt_count,
    leaseUntil: new Date(r.lease_until),
  }));
}

/** Only the worker that still holds the lease (same attempt and lease) may finish a row. */
const holdsLease = (item: ClaimedItem) =>
  and(eq(outbox.id, item.id), eq(outbox.state, "PROCESSING"), eq(outbox.attemptCount, item.attemptCount), eq(outbox.leaseUntil, item.leaseUntil));

async function finishSent(db: Database, item: ClaimedItem, providerMessageId: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(outbox)
    .set({ state: "SENT", providerMessageId, lastErrorCode: null, leaseUntil: null, updatedAt: now })
    .where(holdsLease(item))
    .returning({ id: outbox.id });
  return rows.length === 1;
}

async function finishFailure(
  db: Database,
  item: ClaimedItem,
  code: EmailErrorCode,
  permanent: boolean,
  now: Date,
): Promise<"retried" | "failed" | "lost"> {
  const dead = permanent || item.attemptCount >= MAX_ATTEMPTS;
  const rows = await db
    .update(outbox)
    .set(
      dead
        ? { state: "FAILED", lastErrorCode: code, leaseUntil: null, updatedAt: now }
        : {
            state: "PENDING",
            lastErrorCode: code,
            leaseUntil: null,
            nextAttemptAt: new Date(now.getTime() + backoffMs(item.attemptCount)),
            updatedAt: now,
          },
    )
    .where(holdsLease(item))
    .returning({ id: outbox.id });
  if (rows.length !== 1) return "lost";
  return dead ? "failed" : "retried";
}

async function render(db: Database, item: ClaimedItem, opts: WorkerOptions): Promise<{ to: string; mail: RenderedEmail }> {
  const [row] = await db
    .select({ id: lead.id, reference: lead.reference, type: lead.type, name: lead.name, email: lead.normalizedEmail })
    .from(lead)
    .where(sql`${lead.id}::text = ${item.resourceId}`)
    .limit(1);
  if (!row) throw new EmailSendError("NO_RECIPIENT", true);
  if (item.kind === "LEAD_CREATED") {
    if (!opts.ownerTo) throw new EmailSendError("NO_RECIPIENT", true);
    return {
      to: opts.ownerTo,
      mail: renderOwnerNotification({ reference: row.reference, leadType: row.type, appUrl: opts.appUrl ?? "", leadId: row.id }),
    };
  }
  if (item.kind === "LEAD_ACK") {
    if (!row.email) throw new EmailSendError("NO_RECIPIENT", true);
    return { to: row.email, mail: renderAcknowledgement({ reference: row.reference, name: row.name }) };
  }
  throw new EmailSendError("NO_RECIPIENT", true);
}

async function handle(db: Database, adapter: EmailAdapter, item: ClaimedItem, opts: WorkerOptions, now: Date): Promise<keyof ProcessResult> {
  const base = { outboxId: item.id, kind: item.kind, attempt: item.attemptCount };
  try {
    const { to, mail } = await render(db, item, opts);
    const { id } = await adapter.send({ to, ...mail, idempotencyKey: item.eventKey });
    if (!(await finishSent(db, item, id, now))) {
      logEvent("warn", "outbox lease lost after send", { ...base, event: "outbox.lease_lost" }, opts.sink);
      return "leaseLost";
    }
    logEvent("info", "outbox sent", { ...base, event: "outbox.sent" }, opts.sink);
    return "sent";
  } catch (error) {
    const known = error instanceof EmailSendError ? error : new EmailSendError("UNKNOWN_ERROR");
    const outcome = await finishFailure(db, item, known.code, known.permanent, now);
    logEvent(outcome === "failed" ? "error" : "warn", `outbox ${outcome}`, { ...base, event: `outbox.${outcome}`, code: known.code }, opts.sink);
    return outcome === "lost" ? "leaseLost" : outcome;
  }
}

async function run(db: Database, adapter: EmailAdapter, opts: WorkerOptions, resourceId?: string): Promise<ProcessResult> {
  const now = opts.now ?? new Date();
  const items = await claimBatch(db, { now, limit: opts.limit ?? DEFAULT_BATCH, leaseMs: opts.leaseMs, resourceId });
  const result: ProcessResult = { claimed: items.length, sent: 0, retried: 0, failed: 0, leaseLost: 0 };
  for (const item of items) result[await handle(db, adapter, item, opts, opts.now ?? new Date())] += 1;
  return result;
}

/** Processes due outbox rows. Safe to run concurrently: each row is claimed by exactly one worker. */
export function processOutbox(db: Database, adapter: EmailAdapter, opts: WorkerOptions = {}): Promise<ProcessResult> {
  return run(db, adapter, opts);
}

/** Processes due rows for one lead (used right after the lead commits). */
export function processForResource(db: Database, adapter: EmailAdapter, leadId: string, opts: WorkerOptions = {}): Promise<ProcessResult> {
  return run(db, adapter, opts, leadId);
}
