import type { Pool } from "pg";
import { makeStaff, unverify, type TestStaff } from "./admin";
import type { TestDatabase } from "./database";
import { insertBookingFixture, insertFileAsset, insertRow, type BookingFixture } from "./release-b";

/**
 * Two organizations with sentinel data and one principal per access class, all synthetic. Used by the authorization matrix,
 * the server-action matrix and the tenant isolation sweep.
 */
export const SENTINEL_A = "SENTINEL-ORG-A-ONLY";

export type PrincipalName = "anonymous" | "unverified" | "plain" | "staff" | "inactiveStaff" | "adminA" | "viewerA" | "adminB" | "revokedA";
export const PRINCIPALS: readonly PrincipalName[] = ["anonymous", "unverified", "plain", "staff", "inactiveStaff", "adminA", "viewerA", "adminB", "revokedA"];

export interface World {
  cookies: Record<PrincipalName, string | undefined>;
  users: Record<Exclude<PrincipalName, "anonymous">, TestStaff>;
  bookingA: BookingFixture;
  bookingB: BookingFixture;
  assetA: string;
  assetB: string;
}

async function join(database: TestDatabase, orgId: string, role: string, status = "ACTIVE"): Promise<TestStaff> {
  const u = await makeStaff(database, { asStaff: false });
  await insertRow(database.pool, "membership", { organization_id: orgId, user_id: u.id, role, status });
  return u;
}

export async function buildWorld(database: TestDatabase): Promise<World> {
  const pool = database.pool;
  const bookingA = await insertBookingFixture(pool);
  const bookingB = await insertBookingFixture(pool);
  await pool.query(`UPDATE organization SET display_name = $2 WHERE id = $1`, [bookingA.orgId, `${SENTINEL_A} Ltd`]);
  const assetA = await insertFileAsset(pool, bookingA.staffId, { organization_id: bookingA.orgId, booking_id: bookingA.bookingId });
  const assetB = await insertFileAsset(pool, bookingB.staffId, { organization_id: bookingB.orgId, booking_id: bookingB.bookingId });

  const users = {
    unverified: await makeStaff(database, { asStaff: false, verified: false }),
    plain: await makeStaff(database, { asStaff: false }),
    staff: await makeStaff(database),
    inactiveStaff: await makeStaff(database, { active: false }),
    adminA: await join(database, bookingA.orgId, "ADVERTISER_ADMIN"),
    viewerA: await join(database, bookingA.orgId, "ADVERTISER_VIEWER"),
    adminB: await join(database, bookingB.orgId, "ADVERTISER_ADMIN"),
    revokedA: await join(database, bookingA.orgId, "ADVERTISER_ADMIN", "REVOKED"),
  };
  await unverify(database, users.unverified.id);
  const cookies = { anonymous: undefined, ...Object.fromEntries(Object.entries(users).map(([k, v]) => [k, v.cookie])) } as World["cookies"];
  return { cookies, users, bookingA, bookingB, assetA, assetB };
}

/** Row counts of every table in the public schema. Equal snapshots prove a request wrote nothing. */
export async function snapshotAll(pool: Pool): Promise<Record<string, number>> {
  const tables = (await pool.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name);
  const rows = (await pool.query<{ t: string; n: number }>(tables.map((t) => `SELECT '${t}' AS t, count(*)::int AS n FROM "${t}"`).join(" UNION ALL "))).rows;
  return Object.fromEntries(rows.map((r) => [r.t, r.n]));
}

/** Snapshot without the rate limit counters, which every authorised request legitimately moves. */
export function withoutRateLimit(snapshot: Record<string, number>): Record<string, number> {
  const copy = { ...snapshot };
  delete copy.rate_limit_window;
  return copy;
}
