import { randomBytes } from "node:crypto";
import type { Pool } from "pg";

export async function expectPgError(promise: Promise<unknown>, code: string | readonly string[], constraint?: string): Promise<void> {
  const codes = typeof code === "string" ? [code] : code;
  const label = codes.join("|");
  try {
    await promise;
  } catch (error) {
    const e = error as { code?: string; constraint?: string; message?: string };
    if (!codes.includes(e.code ?? "") || (constraint && e.constraint !== constraint)) {
      throw new Error(`Expected Postgres error ${label}${constraint ? ` (${constraint})` : ""}, got ${e.code} (${e.constraint ?? e.message})`);
    }
    return;
  }
  throw new Error(`Expected Postgres error ${label}${constraint ? ` (${constraint})` : ""}, but the statement succeeded`);
}

export const PG = {
  unique: "23505",
  check: "23514",
  integrity: "23000",
  foreignKey: "23503",
  // ON DELETE RESTRICT raises 23001 (restrict_violation) or 23503 (foreign_key_violation)
  // depending on the PostgreSQL major version, so accept both and assert the constraint name.
  restrict: ["23001", "23503"],
} as const;

export const randomReference = (): string => `KX-${randomBytes(4).toString("hex").toUpperCase()}`;

export async function insertLead(pool: Pool, overrides: Record<string, unknown> = {}): Promise<{ id: string; reference: string }> {
  const row = {
    reference: randomReference(),
    type: "ADVERTISER",
    name: "SYNTHETIC Test",
    organization: "SYNTHETIC Org",
    normalized_email: "t@example.test",
    consent_version: "v-test",
    consent_ack_at: new Date().toISOString(),
    ...overrides,
  };
  const keys = Object.keys(row);
  const result = await pool.query<{ id: string; reference: string }>(
    `INSERT INTO lead (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id, reference`,
    Object.values(row),
  );
  return result.rows[0]!;
}

export async function insertStaff(pool: Pool): Promise<string> {
  const id = `u_${randomBytes(6).toString("hex")}`;
  await pool.query(`INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, 'SYNTHETIC Staff', $2, true)`, [id, `${id}@example.test`]);
  await pool.query(`INSERT INTO staff (user_id, role) VALUES ($1, 'ADMIN')`, [id]);
  return id;
}

export async function insertSite(pool: Pool, slug = `site-${randomBytes(4).toString("hex")}`): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `INSERT INTO site (internal_name, public_title, slug, type_context, area, city) VALUES ('SYNTHETIC', 'SYNTHETIC', $1, 'venue', 'Area', 'City') RETURNING id`,
    [slug],
  );
  return result.rows[0]!.id;
}

export async function insertPlacement(pool: Pool, siteId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const row = {
    site_id: siteId,
    public_slug: `pl-${randomBytes(4).toString("hex")}`,
    format: "WALL",
    public_title: "SYNTHETIC",
    capacity: 1,
    ...overrides,
  };
  const keys = Object.keys(row);
  const result = await pool.query<{ id: string }>(
    `INSERT INTO placement (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
    Object.values(row),
  );
  return result.rows[0]!.id;
}
