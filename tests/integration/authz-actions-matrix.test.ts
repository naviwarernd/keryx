import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { closeAppDb, configureAppEnv } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { buildWorld, PRINCIPALS, snapshotAll, type PrincipalName, type World } from "./helpers/world";
import { RELEASE_B_REGISTRY } from "../helpers/release-b-registry";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current, cookies: async () => ({ has: () => false, get: () => undefined }) };
});

/**
 * Server actions are not HTTP routes, so the route matrix cannot reach them. Every Release B action in the registry is invoked
 * directly (the same function Next calls) with an empty form for every principal, flag on and off. Next signals redirect() and
 * notFound() by throwing digests; those are what a visitor would see.
 */
type Action = (data: FormData) => Promise<unknown>;
const modules = import.meta.glob("../../src/app/admin/**/actions.ts") as Record<string, () => Promise<Record<string, Action>>>;

let database: TestDatabase;
let world: World;
beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  Object.assign(process.env, { ENABLE_PILOT_PORTAL: "true" });
  world = await buildWorld(database);
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});

const actions = Object.entries(RELEASE_B_REGISTRY)
  .filter(([, spec]) => spec.family === "action")
  .map(([key]) => {
    const [, rest] = key.split(" ") as [string, string];
    const [dir, name] = rest.split("#") as [string, string];
    return { key, dir, name };
  });

/** Every id-like field a Release B action reads, set to a well-formed nonexistent UUID so the call gets past input validation and reaches the access check. */
const ID_FIELDS = ["bookingId", "creativeVersionId", "evidenceId", "incidentId", "invitationId", "invoiceId", "mappingId", "organizationId", "paymentId", "placementId", "quoteId", "reportId", "settlementId", "siteId", "unitId", "userId", "versionId", "id"];
const NIL = "00000000-0000-4000-8000-000000000000";
function form(): FormData {
  const data = new FormData();
  for (const field of ID_FIELDS) data.set(field, field === "userId" ? "u_nonexistent" : NIL);
  return data;
}

type Outcome = "notFound" | "login" | "redirect" | "returned" | "crashed";
async function run(dir: string, name: string, cookie: string | undefined): Promise<{ outcome: Outcome; detail: string }> {
  requestHeaders.current = new Headers(cookie ? { cookie } : {});
  const mod = await modules[`../../src/app/${dir}/actions.ts`]!();
  try {
    await mod[name]!(form());
    return { outcome: "returned", detail: "" };
  } catch (error) {
    const digest = typeof (error as { digest?: unknown })?.digest === "string" ? (error as { digest: string }).digest : "";
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;404")) return { outcome: "notFound", detail: digest };
    if (digest.startsWith("NEXT_REDIRECT")) return { outcome: digest.includes("/login") ? "login" : "redirect", detail: digest };
    return { outcome: "crashed", detail: String((error as Error)?.message ?? error).slice(0, 200) };
  }
}

describe("server action matrix", () => {
  it("covers the Release B actions found in the registry", () => {
    expect(actions.length).toBeGreaterThan(40);
  });

  it("flag off: every action is a plain notFound for every principal, before any session or database read, with zero side effects", async () => {
    delete process.env.ENABLE_PILOT_PORTAL;
    try {
      const before = await snapshotAll(database.pool);
      const failures: string[] = [];
      for (const a of actions) {
        for (const principal of ["anonymous", "staff", "adminA"] as const) {
          const r = await run(a.dir, a.name, world.cookies[principal]);
          if (r.outcome !== "notFound") failures.push(`${a.key} as ${principal}: ${r.outcome} ${r.detail}`);
        }
      }
      expect(failures).toEqual([]);
      expect(await snapshotAll(database.pool)).toEqual(before);
    } finally {
      process.env.ENABLE_PILOT_PORTAL = "true";
    }
  });

  const denied: Partial<Record<PrincipalName, Outcome>> = {
    anonymous: "login",
    unverified: "notFound",
    plain: "notFound",
    inactiveStaff: "notFound",
    adminA: "notFound",
    viewerA: "notFound",
    adminB: "notFound",
    revokedA: "notFound",
  };
  for (const principal of PRINCIPALS) {
    it(`${principal}: ${denied[principal] ? `${denied[principal]} for every action` : "never crashes"}, writes nothing when denied`, async () => {
      const before = await snapshotAll(database.pool);
      const failures: string[] = [];
      for (const a of actions) {
        const r = await run(a.dir, a.name, world.cookies[principal]);
        const want = denied[principal];
        if (want) {
          if (r.outcome !== want) failures.push(`${a.key}: ${r.outcome} ${r.detail}`);
        } else if (r.outcome === "crashed" || r.outcome === "login") {
          failures.push(`${a.key}: staff got ${r.outcome} ${r.detail}`);
        }
      }
      expect(failures).toEqual([]);
      if (denied[principal]) expect(await snapshotAll(database.pool)).toEqual(before);
    });
  }
});
