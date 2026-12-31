import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv, ORIGIN } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { buildWorld, type World } from "./helpers/world";
import { RELEASE_B_REGISTRY } from "../helpers/release-b-registry";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

/**
 * Error shape without leakage: forced failures (broken tables, so the database raises real SQL errors), malformed and hostile bodies. Every
 * response of every Release B route must carry only the documented envelope, and neither the responses nor the logs may contain SQL, relation
 * names, stack frames, file paths, connection strings or secrets.
 */
type Handler = (request: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const modules = import.meta.glob("../../src/app/api/**/route.ts") as Record<string, () => Promise<Record<string, Handler>>>;
const NIL = "00000000-0000-4000-8000-000000000000";
const SECRET = "SENTINEL-ENV-SECRET-" + "x".repeat(24);
let database: TestDatabase;
let world: World;
const lines: string[] = [];
let restore: Array<() => void> = [];

const LEAK = /\b(select|insert into|update\s+\w+\s+set|delete from)\b|relation "|column "|syntax error|violates|duplicate key|constraint|pg_catalog|postgres(ql)?:\/\/|node_modules|\/projects\/|\.tsx?:\d+|\bat\s+\S+\s+\(|stack|ECONN|DrizzleQueryError|error: |SQLSTATE|password/i;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true", CREATIVE_STORAGE_MODE: "test", CRON_SECRET: SECRET });
  world = await buildWorld(database);
  const capture = (...args: unknown[]) => void lines.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}\n${a.stack}` : typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "));
  restore = (["log", "info", "warn", "error", "debug"] as const).map((m) => {
    const spy = vi.spyOn(console, m).mockImplementation(capture);
    return () => spy.mockRestore();
  });
});
afterAll(async () => {
  for (const r of restore) r();
  for (const k of ["ENABLE_PILOT_PORTAL", "CREATIVE_STORAGE_MODE", "CRON_SECRET"]) delete process.env[k];
  await closeAppDb();
  await database.drop();
});

type Entry = { key: string; method: string; route: string; family: string };
const entries: Entry[] = Object.entries(RELEASE_B_REGISTRY)
  .filter(([key]) => /^(GET|POST|PUT|PATCH|DELETE) /.test(key))
  .map(([key, spec]) => ({ key, method: key.split(" ")[0]!, route: key.split(" ")[1]!, family: spec.family }));

async function invoke(entry: Entry, cookie: string | undefined, opts: { body?: string; own?: boolean; contentType?: string } = {}): Promise<Response> {
  const params: Record<string, string> = {};
  for (const name of entry.route.match(/\[(\w+)\]/g)?.map((m) => m.slice(1, -1)) ?? []) params[name] = NIL;
  if (opts.own && entry.route.startsWith("api/v1/portal/bookings/[id]")) params.id = world.bookingA.bookingId;
  if (opts.own && entry.route.startsWith("api/v1/portal/assets/[id]")) params.id = world.assetA;
  const url = `${ORIGIN}/${entry.route.replace(/\[(\w+)\]/g, (_, n: string) => params[n]!)}`;
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  const mutating = entry.method !== "GET";
  if (mutating) headers.set("origin", ORIGIN);
  if (mutating) headers.set("content-type", opts.contentType ?? "application/json");
  if (entry.family === "cron") headers.set("authorization", `Bearer ${SECRET}`);
  requestHeaders.current = headers;
  const handler = await modules[`../../src/app/${entry.route}/route.ts`]!();
  return handler[entry.method]!(new Request(url, { method: entry.method, headers, body: mutating ? (opts.body ?? "{}") : undefined }), { params: Promise.resolve(params) });
}

const ENVELOPE_KEYS = new Set(["code", "message", "fields"]);
async function expectCleanEnvelope(label: string, response: Response): Promise<void> {
  const text = await response.text();
  expect(text, `${label}: leaked internals`).not.toMatch(LEAK);
  expect(text, label).not.toContain(SECRET);
  if (response.status >= 400 && response.headers.get("content-type")?.includes("json")) {
    const body = JSON.parse(text) as { error?: Record<string, unknown>; requestId?: string };
    if (body.error && typeof body.error === "object") {
      for (const key of Object.keys(body.error)) expect(ENVELOPE_KEYS.has(key), `${label}: unexpected error key ${key}`).toBe(true);
      expect(typeof body.error.code, label).toBe("string");
    }
  }
  expect(response.headers.get("cache-control") ?? "", label).toMatch(/no-store/);
}

describe("forced database failures", () => {
  it("every Release B route answers with a generic envelope when its tables are broken, and nothing is written to the logs but codes", async () => {
    // The guard tables (user, session, staff, membership, organization) stay intact so requests reach the handlers.
    const keep = new Set(["user", "session", "staff", "membership", "organization", "account", "verification", "rate_limit_window", "idempotency"]);
    const tables = (await database.pool.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`)).rows.map((r) => r.table_name).filter((t) => !keep.has(t));
    for (const t of tables) await database.pool.query(`ALTER TABLE "${t}" RENAME TO "broken_${t}"`);
    const statuses = new Map<number, number>();
    try {
      for (const entry of entries) {
        const cookie = entry.family === "admin" || entry.family === "admin-upload" ? world.cookies.staff : entry.family === "cron" ? undefined : world.cookies.adminA;
        const response = await invoke(entry, cookie, { own: true });
        statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1);
        const code = response.status;
        expect(code, entry.key).toBeLessThan(600);
        if (code >= 500) {
          const body = (await response.clone().json().catch(() => null)) as { error?: { code?: string; message?: string }; requestId?: string } | null;
          if (typeof (body as { error?: unknown } | null)?.error === "string") expect(["unavailable"], `${entry.key}`).toContain((body as unknown as { error: string }).error);
          else if (body?.error) expect(["INTERNAL_ERROR", "UNAVAILABLE", "STORAGE_DISABLED"], `${entry.key}: ${JSON.stringify(body.error)}`).toContain(body.error.code);
        }
        await expectCleanEnvelope(entry.key, response);
      }
    } finally {
      for (const t of tables) await database.pool.query(`ALTER TABLE "broken_${t}" RENAME TO "${t}"`);
    }
    // The test is meaningful only if failures actually happened.
    const serverErrors = [...statuses.entries()].filter(([s]) => s >= 500).reduce((n, [, c]) => n + c, 0);
    expect(serverErrors, `status histogram ${JSON.stringify([...statuses])}`).toBeGreaterThan(20);
    const logs = lines.join("\n");
    expect(logs).not.toMatch(/relation "|syntax error|select |insert into|\bat\s+\S+\s+\(|postgres(ql)?:\/\//i);
    expect(logs).not.toContain(SECRET);
    expect(logs).toContain("unhandled");
  });
});

describe("hostile and malformed bodies", () => {
  const bodies: Array<[string, string, string?]> = [
    ["invalid JSON", "{nope"],
    ["empty body", ""],
    ["a JSON array", "[1,2,3]"],
    ["JSON null", "null"],
    ["a bare string", '"x"'],
    ["a deeply nested object", `${'{"a":'.repeat(500)}1${"}".repeat(500)}`],
    ["__proto__ pollution", '{"__proto__":{"admin":true},"constructor":{"prototype":{"x":1}}}'],
    ["wrong types everywhere", '{"expectedVersion":"1","reason":{"a":1},"amountPesewas":[],"email":5,"token":{},"mode":false}'],
    ["an oversize body", JSON.stringify({ pad: "x".repeat(2_200_000) })],
    ["control characters and NULs", '{"reason":"a\\u0000b\\u0007","note":"\\ud800"}'],
    ["form content type with JSON text", "{}", "application/x-www-form-urlencoded"],
  ];
  // These two take no input at all: they are bounded maintenance commands and accept an empty body by design.
  const NO_INPUT = new Set(["POST api/v1/admin/creatives/purge", "POST api/v1/admin/quotes/expire-due"]);
  for (const [label, body, contentType] of bodies) {
    it(`${label}: every mutating route stays a clean 4xx (never 5xx) with the standard envelope, and writes nothing`, async () => {
      const { snapshotAll } = await import("./helpers/world");
      const before = await snapshotAll(database.pool);
      const failures: string[] = [];
      for (const entry of entries.filter((e) => e.method !== "GET" && e.family !== "cron" && !e.family.endsWith("upload"))) {
        const cookie = entry.family === "admin" ? world.cookies.staff : entry.family === "portal-session" ? world.cookies.plain : world.cookies.adminA;
        const response = await invoke(entry, cookie, { body, contentType, own: true });
        if (response.status >= 500) failures.push(`${entry.key}: ${response.status}`);
        await expectCleanEnvelope(`${entry.key} [${label}]`, response.clone());
        if (response.status < 400 && !NO_INPUT.has(entry.key)) failures.push(`${entry.key}: hostile body accepted with ${response.status}`);
      }
      expect(failures).toEqual([]);
      const strip = ({ rate_limit_window: _r, ...rest }: Record<string, number>) => rest;
      expect(strip(await snapshotAll(database.pool))).toEqual(strip(before));
    });
  }

  it("a 404 for a malformed id has the same envelope as a 404 for an unknown id", async () => {
    const entry = entries.find((e) => e.key === "GET api/v1/admin/quotes/[id]")!;
    const run = async (id: string) => {
      requestHeaders.current = new Headers({ cookie: world.cookies.staff! });
      const handler = await modules[`../../src/app/${entry.route}/route.ts`]!();
      const r = await handler.GET!(new Request(`${ORIGIN}/x`, { headers: requestHeaders.current }), { params: Promise.resolve({ id }) });
      const body = (await r.json()) as { error: { code: string; message: string } };
      return { status: r.status, code: body.error.code, message: body.error.message };
    };
    expect(await run("not-a-uuid")).toEqual(await run(NIL));
    expect(await run("'; DROP TABLE quote;--")).toEqual(await run(NIL));
  });
});
