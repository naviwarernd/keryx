import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { staff, user } from "./identity";

/**
 * Release B (B1) tenancy tables. Nothing here is user-facing or enabled: no service, route or page uses them
 * yet (see docs/adr/0006 and docs/release-b-readiness.md). Advertisers reuse the Better Auth `user` table.
 */

export const ORGANIZATION_LIFECYCLES = ["ACTIVE", "SUSPENDED", "ARCHIVED"] as const;
export const MEMBERSHIP_ROLES = ["ADVERTISER_ADMIN", "ADVERTISER_VIEWER"] as const;
export const MEMBERSHIP_STATUSES = ["ACTIVE", "REVOKED"] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const organization = pgTable(
  "organization",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    displayName: text("display_name").notNull(),
    billingName: text("billing_name"),
    // Private accounting contact: never exposed publicly.
    billingContact: text("billing_contact"),
    ownerVerifiedBy: text("owner_verified_by").references(() => staff.userId, { onDelete: "restrict" }),
    lifecycle: text("lifecycle", { enum: ORGANIZATION_LIFECYCLES }).notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    index("organization_lifecycle_idx").on(t.lifecycle),
    check("organization_lifecycle_check", sql`${t.lifecycle} in (${inList(ORGANIZATION_LIFECYCLES)})`),
    check("organization_display_name_check", sql`char_length(btrim(${t.displayName})) > 0`),
    check("organization_version_check", sql`${t.version} >= 1`),
  ],
);

export const membership = pgTable(
  "membership",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    role: text("role", { enum: MEMBERSHIP_ROLES }).notNull(),
    status: text("status", { enum: MEMBERSHIP_STATUSES }).notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("membership_org_user_key").on(t.organizationId, t.userId),
    index("membership_user_idx").on(t.userId, t.status),
    check("membership_role_check", sql`${t.role} in (${inList(MEMBERSHIP_ROLES)})`),
    check("membership_status_check", sql`${t.status} in (${inList(MEMBERSHIP_STATUSES)})`),
    check("membership_version_check", sql`${t.version} >= 1`),
  ],
);

/** Single-use invitation. Only the hash of the token is stored; consumption is a service rule (B2). */
export const invitation = pgTable(
  "invitation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "restrict" }),
    intendedVerifiedEmail: text("intended_verified_email").notNull(),
    role: text("role", { enum: MEMBERSHIP_ROLES }).notNull().default("ADVERTISER_VIEWER"),
    nonceHash: text("nonce_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    consumedBy: text("consumed_by").references(() => user.id, { onDelete: "restrict" }),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => staff.userId, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invitation_nonce_hash_key").on(t.nonceHash),
    index("invitation_org_idx").on(t.organizationId),
    index("invitation_email_idx").on(t.intendedVerifiedEmail),
    check("invitation_role_check", sql`${t.role} in (${inList(MEMBERSHIP_ROLES)})`),
    check("invitation_email_check", sql`${t.intendedVerifiedEmail} = lower(btrim(${t.intendedVerifiedEmail})) and char_length(${t.intendedVerifiedEmail}) > 0`),
    check("invitation_nonce_hash_check", sql`char_length(${t.nonceHash}) >= 32`),
    check("invitation_expiry_check", sql`${t.expiresAt} > ${t.createdAt}`),
    // Consumption records the time and the consuming user together, or neither.
    check("invitation_consumed_pair_check", sql`(${t.consumedAt} is null) = (${t.consumedBy} is null)`),
  ],
);
