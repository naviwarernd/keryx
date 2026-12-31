import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv, ORIGIN } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { buildWorld, PRINCIPALS, SENTINEL_A, snapshotAll, type PrincipalName, type World } from "./helpers/world";
import { RELEASE_B_REGISTRY } from "../helpers/release-b-registry";
import { fillParams } from "../helpers/route-enumerator";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

/**
 * Authorization matrix over EVERY Release B route handler (api/v1/admin, api/v1/portal, cron) x principals, with the flag on and off.
 * The table comes from tests/helpers/release-b-registry.ts, which tests/unit/release-b-route-coverage.test.ts keeps equal to the
 * routes found in src/app. Denied requests must leave every table unchanged and disclose nothing. Documented in docs/release-b-security-qa.md.
 */

type Handler = (request: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const modules = import.meta.glob("../../src/app/api/**/route.ts") as Record<string, () => Promise<Record<string, Handler>>>;
const NIL = "00000000-0000-4000-8000-000000000000";
const CRON_SECRET = "c".repeat(40);

let database: TestDatabase;
let world: World;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true", CREATIVE_STORAGE_MODE: "test", CRON_SECRET });
  world = await buildWorld(database);
});
afterAll(async () => {
  for (const name of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "CRON_SECRET"]) delete process.env[name];
  await closeAppDb();
  await database.drop();
});

type Entry = { key: string; method: string; route: string; family: string; mutating: boolean };
const entries: Entry[] = Object.entries(RELEASE_B_REGISTRY)
  .filter(([key]) => /^(GET|POST|PUT|PATCH|DELETE) /.test(key))
  .map(([key, spec]) => {
    const [method, route] = key.split(" ") as [string, string];
    return { key, method, route, family: spec.family, mutating: method !== "GET" };
  });

/** Concrete ids: own records for portal routes (so an authorised member really reaches data), the nil UUID otherwise. */
function paramsFor(entry: Entry, own: boolean): Record<string, string> {
  const params: Record<string, string> = {};
  for (const name of entry.route.match(/\[(\w+)\]/g)?.map((m) => m.slice(1, -1)) ?? []) params[name] = NIL;
  if (!own) return params;
  if (entry.route.startsWith("api/v1/portal/bookings/[id]")) params.id = world.bookingA.bookingId;
  if (entry.route.startsWith("api/v1/portal/assets/[id]")) params.id = world.assetA;
  return params;
}

async function invoke(entry: Entry, cookie: string | undefined, opts: { own?: boolean; origin?: string | null; headers?: Record<string, string> } = {}): Promise<Response> {
  const params = paramsFor(entry, opts.own ?? false);
  const url = `${ORIGIN}/${fillParamsWith(entry.route, params)}`;
  const headers = new Headers(opts.headers);
  if (cookie) headers.set("cookie", cookie);
  const hasBody = entry.method !== "GET";
  const origin = opts.origin === undefined ? ORIGIN : opts.origin;
  if (hasBody && origin !== null) headers.set("origin", origin);
  if (hasBody && entry.family !== "portal-upload" && entry.family !== "admin-upload") headers.set("content-type", "application/json");
  requestHeaders.current = headers;
  const handler = await modules[`../../src/app/${entry.route}/route.ts`]!();
  return handler[entry.method]!(new Request(url, { method: entry.method, headers, body: hasBody ? "{}" : undefined }), { params: Promise.resolve(params) });
}

function fillParamsWith(route: string, params: Record<string, string>): string {
  return route.replace(/\[(\w+)\]/g, (_, name: string) => params[name] ?? NIL);
}

type Body = { error?: { code?: string; message?: string; fields?: unknown }; data?: unknown };
async function summarize(response: Response): Promise<{ status: number; code?: string; text: string; json: Body | null }> {
  const text = await response.text();
  let json: Body | null = null;
  try {
    json = JSON.parse(text) as Body;
  } catch {
    json = null;
  }
  return { status: response.status, code: json?.error?.code, text, json };
}
/** The part of a response that must be identical for a foreign and a nonexistent record. */
const shape = (s: Awaited<ReturnType<typeof summarize>>) => JSON.stringify({ status: s.status, code: s.code, message: s.json?.error?.message });

const apiEntries = entries.filter((e) => e.family === "admin" || e.family === "portal" || e.family === "portal-session");

describe("authorization matrix: staff API (admin family)", () => {
  const admin = entries.filter((e) => e.family === "admin");
  const expectedDeny: Partial<Record<PrincipalName, [number, string]>> = {
    anonymous: [401, "UNAUTHENTICATED"],
    unverified: [403, "FORBIDDEN"],
    plain: [403, "FORBIDDEN"],
    inactiveStaff: [403, "FORBIDDEN"],
    adminA: [403, "FORBIDDEN"],
    viewerA: [403, "FORBIDDEN"],
    adminB: [403, "FORBIDDEN"],
    revokedA: [403, "FORBIDDEN"],
  };

  for (const principal of PRINCIPALS) {
    it(`${principal}: ${expectedDeny[principal] ? `${expectedDeny[principal]![0]} ${expectedDeny[principal]![1]} on every route` : "reaches every route handler"}, with no side effects when denied`, async () => {
      const before = await snapshotAll(database.pool);
      const failures: string[] = [];
      for (const entry of admin) {
        const s = await summarize(await invoke(entry, world.cookies[principal]));
        const want = expectedDeny[principal];
        if (want) {
          if (s.status !== want[0] || s.code !== want[1]) failures.push(`${entry.key}: got ${s.status} ${s.code}`);
          // Generic body: only a code, never the reason, a stack, ids or the staff roster.
          if (s.json?.data !== undefined) failures.push(`${entry.key}: denial carried data`);
          if (s.text.length > 400) failures.push(`${entry.key}: denial body too long`);
        } else if (s.status === 401 || s.status >= 500 || (s.status === 403 && ["FORBIDDEN", "ORIGIN_NOT_ALLOWED"].includes(s.code ?? ""))) {
          failures.push(`${entry.key}: staff was refused with ${s.status} ${s.code}`);
        }
      }
      expect(failures).toEqual([]);
      if (expectedDeny[principal]) expect(await snapshotAll(database.pool)).toEqual(before);
    });
  }
});

describe("authorization matrix: portal API (organization scoped)", () => {
  const portal = entries.filter((e) => e.family === "portal");
  const noOrgRoutes = new Set(["GET api/v1/portal/bookings"]);

  it("anonymous: 401 on every portal route, with no side effects", async () => {
    const before = await snapshotAll(database.pool);
    for (const entry of portal) {
      const s = await summarize(await invoke(entry, undefined, { own: true }));
      expect([s.status, s.code], entry.key).toEqual([401, "UNAUTHENTICATED"]);
    }
    expect(await snapshotAll(database.pool)).toEqual(before);
  });

  it("unverified email: 403 on every portal route", async () => {
    for (const entry of portal) expect((await invoke(entry, world.cookies.unverified, { own: true })).status, entry.key).toBe(403);
  });

  for (const principal of ["plain", "staff", "inactiveStaff", "revokedA", "adminB"] as const) {
    it(`${principal}: foreign or non-member access is the same 404 as a nonexistent record, with no data and no side effects`, async () => {
      const before = await snapshotAll(database.pool);
      const failures: string[] = [];
      for (const entry of portal) {
        const foreign = await summarize(await invoke(entry, world.cookies[principal], { own: true }));
        const missing = await summarize(await invoke(entry, world.cookies[principal], { own: false }));
        // adminB legitimately owns the portal list (selected from ITS memberships) but must never see org A data in it.
        if (principal === "adminB" && noOrgRoutes.has(entry.key)) {
          if (foreign.status !== 200) failures.push(`${entry.key}: adminB list ${foreign.status}`);
        } else {
          if (foreign.status !== 404) failures.push(`${entry.key}: ${principal} got ${foreign.status} ${foreign.code}`);
          if (shape(foreign) !== shape(missing)) failures.push(`${entry.key}: foreign differs from nonexistent (${shape(foreign)} vs ${shape(missing)})`);
        }
        for (const [label, s] of [["foreign", foreign], ["missing", missing]] as const) {
          for (const needle of [SENTINEL_A, world.bookingA.bookingId, world.bookingA.orgId, world.assetA]) {
            if (s.text.includes(needle)) failures.push(`${entry.key} (${label}): response contains organization A data`);
          }
        }
      }
      expect(failures).toEqual([]);
      expect(await snapshotAll(database.pool)).toEqual(before);
    });
  }

  it("adminA: own records are reachable (200 for the reads that have data) and carry the sentinel", async () => {
    const list = await summarize(await invoke(entries.find((e) => e.key === "GET api/v1/portal/bookings")!, world.cookies.adminA));
    expect(list.status).toBe(200);
    expect(list.text).toContain(world.bookingA.bookingId);
    const detail = await summarize(await invoke(entries.find((e) => e.key === "GET api/v1/portal/bookings/[id]")!, world.cookies.adminA, { own: true }));
    expect(detail.status).toBe(200);
    expect(detail.text).toContain(world.bookingA.bookingId);
    for (const entry of portal) {
      const s = await summarize(await invoke(entry, world.cookies.adminA, { own: true }));
      expect(s.status, entry.key).not.toBe(401);
      expect(s.status, entry.key).toBeLessThan(500);
      expect(s.code === "FORBIDDEN" || s.code === "ORIGIN_NOT_ALLOWED", `${entry.key} refused the owner`).toBe(false);
    }
  });

  it("viewerA: reads work, every portal write is denied with 403 and writes nothing", async () => {
    const before = await snapshotAll(database.pool);
    for (const entry of portal.filter((e) => e.mutating)) {
      const s = await summarize(await invoke(entry, world.cookies.viewerA, { own: true }));
      expect([s.status, s.code], entry.key).toEqual([403, "FORBIDDEN"]);
    }
    const read = await summarize(await invoke(entries.find((e) => e.key === "GET api/v1/portal/bookings/[id]")!, world.cookies.viewerA, { own: true }));
    expect(read.status).toBe(200);
    const stripRate = ({ rate_limit_window: _r, ...rest }: Record<string, number>) => rest;
    expect(stripRate(await snapshotAll(database.pool))).toEqual(stripRate(before));
  });
});

describe("authorization matrix: invitation acceptance (signed-in user, any role)", () => {
  const accept = entries.find((e) => e.family === "portal-session")!;
  it("anonymous 401, unverified 403, every verified signed-in principal reaches the handler (bad token is not a 401/403/5xx)", async () => {
    expect((await invoke(accept, undefined)).status).toBe(401);
    expect((await invoke(accept, world.cookies.unverified)).status).toBe(403);
    for (const principal of ["plain", "staff", "inactiveStaff", "adminA", "viewerA", "adminB", "revokedA"] as const) {
      const s = await summarize(await invoke(accept, world.cookies[principal]));
      expect([401, 403]).not.toContain(s.status);
      expect(s.status).toBeLessThan(500);
    }
  });
});

describe("authorization matrix: CSRF and origin on every mutating route", () => {
  const mutating = apiEntries.filter((e) => e.mutating);
  for (const [label, origin] of [["a foreign origin", "https://evil.example"], ["no Origin header", null], ["a lookalike host", "http://localhost:3000.evil.example"]] as const) {
    it(`rejects ${label} with 403 ORIGIN_NOT_ALLOWED for an otherwise authorised caller, and writes nothing`, async () => {
      const before = await snapshotAll(database.pool);
      const failures: string[] = [];
      for (const entry of mutating) {
        const cookie = entry.family === "admin" ? world.cookies.staff : world.cookies.adminA;
        const s = await summarize(await invoke(entry, cookie, { own: true, origin }));
        if (s.status !== 403 || s.code !== "ORIGIN_NOT_ALLOWED") failures.push(`${entry.key}: ${s.status} ${s.code}`);
      }
      expect(failures).toEqual([]);
      const strip = ({ rate_limit_window: _r, ...rest }: Record<string, number>) => rest;
      expect(strip(await snapshotAll(database.pool))).toEqual(strip(before));
    });
  }
});

describe("authorization matrix: cron routes", () => {
  const cron = entries.filter((e) => e.family === "cron");
  const call = async (entry: Entry, authorization?: string) => {
    const s = await invoke(entry, undefined, { headers: authorization ? { authorization } : {} });
    return { status: s.status, cache: s.headers.get("cache-control") ?? "", body: await s.text() };
  };
  for (const entry of cron) {
    it(`${entry.key}: 401 without or with a wrong secret, 200 with the secret, nothing in the body but counts`, async () => {
      expect((await call(entry)).status).toBe(401);
      expect((await call(entry, "Bearer wrong")).status).toBe(401);
      expect((await call(entry, `Bearer ${CRON_SECRET.slice(0, -1)}x`)).status).toBe(401);
      expect((await call(entry, CRON_SECRET)).status).toBe(401);
      const ok = await call(entry, `Bearer ${CRON_SECRET}`);
      expect(ok.status).toBe(200);
      expect(ok.cache).toContain("no-store");
      expect(ok.body).not.toContain(CRON_SECRET);
    });
  }
});

describe("authorization matrix: flag off", () => {
  for (const flag of [undefined, "false", "TRUE", "1"]) {
    it(`ENABLE_PILOT_PORTAL=${flag ?? "(unset)"}: every Release B route is 404 for every principal, private no-store, with zero side effects`, async () => {
      const previous = process.env.ENABLE_PILOT_PORTAL;
      if (flag === undefined) delete process.env.ENABLE_PILOT_PORTAL;
      else process.env.ENABLE_PILOT_PORTAL = flag;
      try {
        const before = await snapshotAll(database.pool);
        const failures: string[] = [];
        for (const entry of entries) {
          for (const principal of ["anonymous", "staff", "adminA", "viewerA"] as const) {
            const response = await invoke(entry, world.cookies[principal], { own: true, headers: entry.family === "cron" ? { authorization: `Bearer ${CRON_SECRET}` } : entry.family.endsWith("upload") ? { authorization: "Bearer x" } : {} });
            const s = await summarize(response);
            if (s.status !== 404) failures.push(`${entry.key} as ${principal}: ${s.status}`);
            if (!(response.headers.get("cache-control") ?? "").includes("no-store")) failures.push(`${entry.key}: cache-control ${response.headers.get("cache-control")}`);
            if (entry.family !== "cron" && s.code !== "NOT_FOUND") failures.push(`${entry.key}: code ${s.code}`);
          }
        }
        expect(failures).toEqual([]);
        expect(await snapshotAll(database.pool)).toEqual(before);
      } finally {
        process.env.ENABLE_PILOT_PORTAL = previous;
      }
    });
  }

  it("a production APP_ENV with the flag true is still off (fails closed)", async () => {
    const previous = process.env.APP_ENV;
    process.env.APP_ENV = "production";
    try {
      for (const entry of apiEntries.slice(0, 40)) {
        const s = await summarize(await invoke(entry, world.cookies.staff, { own: true }));
        expect(s.status, entry.key).toBe(404);
      }
    } finally {
      process.env.APP_ENV = previous;
    }
  });
});

describe("authorization matrix: test-adapter upload routes", () => {
  for (const entry of entries.filter((e) => e.family.endsWith("upload"))) {
    it(`${entry.key}: a session is not authority (401 without a scoped token for every principal); 404 when the test store is off`, async () => {
      for (const principal of PRINCIPALS) {
        const s = await summarize(await invoke(entry, world.cookies[principal], { own: true }));
        // A nil or foreign asset id also gives 401 (never reveals which ids exist).
        expect([s.status, s.code], `${entry.key} as ${principal}`).toEqual([401, "UNAUTHENTICATED"]);
      }
      const forged = await summarize(await invoke(entry, world.cookies.staff, { own: true, headers: { authorization: "Bearer forged-token" } }));
      expect(forged.status).toBe(401);
    });
  }
});

describe("authorization matrix: coverage of this file", () => {
  it("exercises every registry route handler at least once", () => {
    const covered = new Set([...apiEntries, ...entries.filter((e) => e.family === "cron" || e.family.endsWith("upload"))].map((e) => e.key));
    expect(entries.filter((e) => !covered.has(e.key)).map((e) => e.key)).toEqual([]);
    expect(fillParams("a/[id]/[x]", "Z")).toBe("a/Z/Z");
  });
});
