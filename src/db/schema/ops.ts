import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const OUTBOX_STATES = ["PENDING", "PROCESSING", "SENT", "FAILED"] as const;
export const AUDIT_ACTOR_TYPES = ["USER", "SYSTEM"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

/** Notification outbox. Holds references only; contact details are resolved at send time. */
export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventKey: text("event_key").notNull(),
    kind: text("kind").notNull(),
    resourceId: text("resource_id").notNull(),
    recipientType: text("recipient_type").notNull(),
    state: text("state", { enum: OUTBOX_STATES }).notNull().default("PENDING"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    providerMessageId: text("provider_message_id"),
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("outbox_event_key_key").on(t.eventKey),
    index("outbox_claim_idx").on(t.state, t.nextAttemptAt),
    check("outbox_state_check", sql`${t.state} in (${inList(OUTBOX_STATES)})`),
    check("outbox_attempt_count_check", sql`${t.attemptCount} >= 0`),
  ],
);

/** Replay protection. Stores a hash of the canonical body, never the raw personal payload. */
export const idempotency = pgTable(
  "idempotency",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    payloadHash: text("payload_hash").notNull(),
    responseCode: integer("response_code"),
    responseJson: jsonb("response_json"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("idempotency_scope_key_key").on(t.scope, t.key),
    index("idempotency_expires_idx").on(t.expiresAt),
    check("idempotency_response_code_check", sql`${t.responseCode} is null or ${t.responseCode} between 100 and 599`),
  ],
);

/** Fixed-window counters keyed by an HMAC of the source identifier. Upsert atomically. */
export const rateLimitWindow = pgTable(
  "rate_limit_window",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    keyHmac: text("key_hmac").notNull(),
    purpose: text("purpose").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(1),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("rate_limit_window_key").on(t.keyHmac, t.purpose, t.windowStart),
    index("rate_limit_expires_idx").on(t.expiresAt),
    check("rate_limit_count_check", sql`${t.count} >= 0`),
  ],
);

/** Append-only (trigger `audit_event_append_only`). Metadata must be a safe allowlist, no PII or secrets. */
export const auditEvent = pgTable(
  "audit_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorType: text("actor_type", { enum: AUDIT_ACTOR_TYPES }).notNull(),
    actorId: text("actor_id"),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
    requestId: text("request_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_event_entity_idx").on(t.entityType, t.entityId, t.occurredAt),
    index("audit_event_occurred_idx").on(t.occurredAt),
    check("audit_event_actor_type_check", sql`${t.actorType} in (${inList(AUDIT_ACTOR_TYPES)})`),
    check("audit_event_actor_id_check", sql`${t.actorType} = 'SYSTEM' or ${t.actorId} is not null`),
  ],
);
