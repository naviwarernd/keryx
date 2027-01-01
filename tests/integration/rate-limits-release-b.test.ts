import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff } from "./helpers/admin";
import { buildWorld, snapshotAll, type World } from "./helpers/world";
import { checkAdminRateLimit, ADMIN_EXPORT_LIMIT, ADMIN_MUTATION_LIMIT } from "../../src/modules/admin/rate-limit";
import { PORTAL_CREATIVE_READ_LIMIT, PORTAL_CREATIVE_WRITE_LIMIT } from "../../src/modules/creatives/http";
import { PORTAL_ACCEPT_LIMIT } from "../../src/modules/organizations/http";
import { PORTAL_BOOKING_READ_LIMIT, PORTAL_RENEWAL_LIMIT } from "../../src/modules/portal/http";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as rejectRoute from "../../src/app/api/v1/admin/payments/[id]/reject/route";
import * as settlementDownload from "../../src/app/api/v1/admin/settlements/[id]/download/route";
import * as tokenRoute from "../../src/app/api/v1/portal/bookings/[id]/creative/upload-token/route";
import * as assetRoute from "../../src/app/api/v1/portal/assets/[id]/route";
import * as bookingRoute from "../../src/app/api/v1/portal/bookings/[id]/route";
import * as renewalRoute from "../../src/app/api/v1/portal/bookings/[id]/renewal/route";
import * as acceptRoute from "../../src/app/api/v1/portal/invitations/accept/route";

/**
 * Rate limits on portal and admin writes (and the reads that cost several queries). For each rule: exactly `max` requests pass the limiter, the
 * next is 429 with Retry-After and a private no-store body, a refused request writes nothing, and another principal is unaffected.
 * Time is frozen mid-window so a minute boundary cannot split a run.
 */
let database: TestDatabase;
let world: World;
const NIL = "00000000-0000-4000-8000-000000000000";

beforeAll(async () => {
  database = await createMigratedDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2031-03-01T10:00:20Z"));
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true", CREATIVE_STORAGE_MODE: "test", RATE_LIMIT_HMAC_SECRET: "r".repeat(40) });
  world = await buildWorld(database);
});
afterAll(async () => {
  vi.useRealTimers();
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "RATE_LIMIT_HMAC_SECRET"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

type Call = (cookie: string | undefined) => Promise<Response>;
async function sweep(rule: { max: number; purpose: string }, call: Call, who: string, other: string): Promise<void> {
  const statuses: number[] = [];
  for (let i = 0; i < rule.max; i++) statuses.push((await call(who)).status);
  expect(statuses.filter((s) => s === 429), `${rule.purpose}: limited too early`).toEqual([]);
  const before = await snapshotAll(database.pool);
  const limited = await call(who);
  expect(limited.status, `${rule.purpose}: request ${rule.max + 1}`).toBe(429);
  expect(limited.headers.get("cache-control")).toBe("private, no-store");
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  expect(Number(limited.headers.get("retry-after"))).toBeLessThanOrEqual(rule.purpose.includes("accept") || rule.purpose.includes("renewal") ? 900 : 60);
  const body = (await limited.json()) as { error: { code: string }; requestId: string };
  expect(body.error.code).toBe("RATE_LIMITED");
  expect(body.requestId).toMatch(/^req_/);
  const after = await snapshotAll(database.pool);
  // The counter itself is the only legitimate change.
  expect({ ...after, rate_limit_window: 0 }).toEqual({ ...before, rate_limit_window: 0 });
  // A different principal has its own budget.
  expect((await call(other)).status, `${rule.purpose}: other principal`).not.toBe(429);
}

describe("every limiter bounds its rule exactly", () => {
  it("admin mutations (120 per minute per staff user)", async () => {
    const other = await makeStaff(database);
    await sweep(ADMIN_MUTATION_LIMIT, (cookie) => callRoute(rejectRoute.POST, "POST", "/x", { cookie, body: {} }, { id: NIL }), world.cookies.staff!, other.cookie);
  });

  it("admin exports and downloads (10 per minute per staff user)", async () => {
    const other = await makeStaff(database);
    await sweep(ADMIN_EXPORT_LIMIT, (cookie) => callRoute(settlementDownload.GET, "GET", "/x?format=csv", { cookie }, { id: NIL }), world.cookies.staff!, other.cookie);
  });

  it("portal creative writes (20 per minute per member)", async () => {
    await sweep(PORTAL_CREATIVE_WRITE_LIMIT, (cookie) => callRoute(tokenRoute.POST, "POST", "/x", { cookie, body: {} }, { id: world.bookingA.bookingId }), world.cookies.adminA!, world.cookies.viewerA!);
  });

  it("portal creative reads (120 per minute per member)", async () => {
    await sweep(PORTAL_CREATIVE_READ_LIMIT, (cookie) => callRoute(assetRoute.GET, "GET", "/x", { cookie }, { id: world.assetA }), world.cookies.adminA!, world.cookies.viewerA!);
  });

  it("portal booking reads (120 per minute per member)", async () => {
    await sweep(PORTAL_BOOKING_READ_LIMIT, (cookie) => callRoute(bookingRoute.GET, "GET", "/x", { cookie }, { id: world.bookingA.bookingId }), world.cookies.adminA!, world.cookies.viewerA!);
  });

  it("portal renewal requests (5 per 15 minutes per member)", async () => {
    await sweep(PORTAL_RENEWAL_LIMIT, (cookie) => callRoute(renewalRoute.POST, "POST", "/x", { cookie, body: {} }, { id: world.bookingA.bookingId }), world.cookies.adminA!, world.cookies.viewerA!);
  });

  it("invitation acceptance attempts (10 per 15 minutes per user)", async () => {
    await sweep(PORTAL_ACCEPT_LIMIT, (cookie) => callRoute(acceptRoute.POST, "POST", "/x", { cookie, body: { token: "A".repeat(43) } }), world.cookies.plain!, world.cookies.adminB!);
  });

  it("the window resets: after the window has passed the same user is served again", async () => {
    const user = await makeStaff(database);
    const call = () => callRoute(rejectRoute.POST, "POST", "/x", { cookie: user.cookie, body: {} }, { id: NIL });
    for (let i = 0; i < ADMIN_MUTATION_LIMIT.max; i++) await call();
    expect((await call()).status).toBe(429);
    vi.setSystemTime(new Date("2031-03-01T10:01:30Z"));
    expect((await call()).status).not.toBe(429);
    vi.setSystemTime(new Date("2031-03-01T10:00:20Z"));
  });

  it("stores only an HMAC of the user id, never the id", async () => {
    const rows = (await database.pool.query(`SELECT row_to_json(r)::text AS t FROM rate_limit_window r`)).rows.map((r) => r.t as string).join("\n");
    expect(rows.length).toBeGreaterThan(0);
    for (const u of Object.values(world.users)) expect(rows).not.toContain(u.id);
  });
});

describe("limits without a secret (documented fail-open, guarded by the env contract)", () => {
  it("checkAdminRateLimit skips counting when no secret is configured; env validation therefore requires the secret for a deployed preview with the portal on", async () => {
    const decisions = [];
    for (let i = 0; i < 500; i++) decisions.push(await checkAdminRateLimit(database.db as never, { secret: undefined, staffUserId: "u", rule: ADMIN_EXPORT_LIMIT }));
    expect(decisions.every((d) => !d.limited)).toBe(true);
    const { parseEnv } = await import("../../src/lib/env");
    expect(() => parseEnv({ APP_ENV: "preview", ENABLE_PILOT_PORTAL: "true" })).toThrow(/RATE_LIMIT_HMAC_SECRET/);
  });
});
