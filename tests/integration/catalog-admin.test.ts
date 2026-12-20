import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auditEvent, placement, publicSettings, readinessRecord, site } from "../../src/db/schema";
import { findPublicPlacementBySlug, listPublicCatalog, queryCatalogPage } from "../../src/lib/catalog";
import { parseEnv } from "../../src/lib/env";
import { AdminError } from "../../src/modules/admin/errors";
import { REQUIRED_REQUIREMENTS } from "../../src/modules/catalog/constants";
import * as svc from "../../src/modules/catalog/service";
import { createLead } from "../../src/modules/leads/service";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { call, closeAppDb, configureAppEnv, deactivate, makeStaff, type TestStaff } from "./helpers/admin";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as sitesRoute from "../../src/app/api/v1/admin/sites/route";
import * as siteRoute from "../../src/app/api/v1/admin/sites/[id]/route";
import * as siteReadinessRoute from "../../src/app/api/v1/admin/sites/[id]/readiness/route";
import * as sitePlacementsRoute from "../../src/app/api/v1/admin/sites/[id]/placements/route";
import * as placementRoute from "../../src/app/api/v1/admin/placements/[id]/route";
import * as publishRoute from "../../src/app/api/v1/admin/placements/[id]/publish/route";
import * as unpublishRoute from "../../src/app/api/v1/admin/placements/[id]/unpublish/route";
import * as settingsRoute from "../../src/app/api/v1/admin/settings/route";
import * as publicList from "../../src/app/api/v1/placements/route";
import * as publicDetail from "../../src/app/api/v1/placements/[slug]/route";

let database: TestDatabase;
let admin: TestStaff;
const db = () => database.db as never;
const ctx = () => ({ userId: admin.id });
const photoExists = async () => true;
const NOW = new Date("2030-06-01T12:00:00Z");
const deps = { now: NOW, photoExists };
const noStore = (r: Response) => expect(r.headers.get("cache-control")).toBe("private, no-store");
const body = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as { data: T; error?: { code: string; fields?: Record<string, string> } };
let seq = 0;

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.ENABLE_PUBLIC_INVENTORY = "true";
  admin = await makeStaff(database);
  await database.db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing();
});
afterAll(async () => {
  delete process.env.ENABLE_PUBLIC_INVENTORY;
  await closeAppDb();
  await database.drop();
});

const siteInput = (over: Record<string, unknown> = {}) => ({
  internalName: "SYNTHETIC internal",
  publicTitle: "SYNTHETIC site",
  slug: `site-${++seq}-${randomUUID().slice(0, 6)}`,
  typeContext: "SYNTHETIC context",
  area: "SYNTHETIC Area",
  city: "SYNTHETIC City",
  privateAddress: "PRIVATE ADDRESS 1",
  privateContact: "PRIVATE CONTACT 1",
  ...over,
});
const wallInput = (over: Record<string, unknown> = {}) => ({
  format: "WALL",
  publicSlug: `wall-${++seq}-${randomUUID().slice(0, 6)}`,
  publicTitle: "SYNTHETIC wall",
  photoAssetRef: "placements/synthetic.jpg",
  widthMm: 3000,
  heightMm: 2000,
  ...over,
});

async function verifyAll(siteId: string, placementId: string | null = null, skip: string[] = [], validUntil = "2030-12-31") {
  for (const requirementType of REQUIRED_REQUIREMENTS) {
    if (skip.includes(requirementType)) continue;
    await svc.upsertReadiness(db(), ctx(), siteId, { requirementType, status: "VERIFIED", validUntil, privateNotes: "PRIVATE NOTE", ...(placementId ? { placementId } : {}) }, undefined, deps);
  }
}
async function ready(over: Record<string, unknown> = {}) {
  const s = await svc.createSite(db(), ctx(), siteInput());
  const p = await svc.createPlacement(db(), ctx(), s.id, wallInput(over));
  await verifyAll(s.id);
  return { s, p };
}
const publish = (id: string, version: number, reason = "Checked documents") => svc.publishPlacement(db(), ctx(), id, { expectedVersion: version, reason }, undefined, deps);
const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as AdminError;
  }
  throw new Error("expected AdminError");
};
const slugsPublic = async (now = NOW) => (await queryCatalogPage(database.db as never, now)).items.map((i) => i.slug);

describe("authorization", () => {
  const someId = randomUUID();
  const handlers: Array<[string, (cookie?: string) => Promise<Response>]> = [
    ["GET sites", (c) => call(sitesRoute.GET, "GET", "/api/v1/admin/sites", { cookie: c })],
    ["POST sites", (c) => call(sitesRoute.POST, "POST", "/api/v1/admin/sites", { cookie: c, body: siteInput() })],
    ["GET site", (c) => call(siteRoute.GET, "GET", "/x", { cookie: c }, someId)],
    ["PATCH site", (c) => call(siteRoute.PATCH, "PATCH", "/x", { cookie: c, body: { expectedVersion: 1, area: "x" } }, someId)],
    ["POST readiness", (c) => call(siteReadinessRoute.POST, "POST", "/x", { cookie: c, body: {} }, someId)],
    ["POST placement", (c) => call(sitePlacementsRoute.POST, "POST", "/x", { cookie: c, body: wallInput() }, someId)],
    ["PATCH placement", (c) => call(placementRoute.PATCH, "PATCH", "/x", { cookie: c, body: { expectedVersion: 1, publicTitle: "x" } }, someId)],
    ["publish", (c) => call(publishRoute.POST, "POST", "/x", { cookie: c, body: { expectedVersion: 1, reason: "x" } }, someId)],
    ["unpublish", (c) => call(unpublishRoute.POST, "POST", "/x", { cookie: c, body: { expectedVersion: 1, reason: "x" } }, someId)],
    ["GET settings", (c) => call(settingsRoute.GET, "GET", "/x", { cookie: c })],
    ["PATCH settings", (c) => call(settingsRoute.PATCH, "PATCH", "/x", { cookie: c, body: { expectedVersion: 1, allowPriceDisplay: true } })],
  ];
  it("denies anonymous, non-staff, unverified and inactive callers on every endpoint", async () => {
    const nonStaff = await makeStaff(database, { asStaff: false });
    const inactive = await makeStaff(database);
    await deactivate(database, inactive.id);
    for (const [name, run] of handlers) {
      const anon = await run();
      expect(anon.status, name).toBe(401);
      noStore(anon);
      for (const who of [nonStaff, inactive]) {
        const r = await run(who.cookie);
        expect([401, 403], name).toContain(r.status);
        noStore(r);
      }
    }
  });
  it("re-verifies staff inside every service method", async () => {
    const gone = await makeStaff(database);
    await deactivate(database, gone.id);
    const c = { userId: gone.id };
    for (const run of [
      () => svc.createSite(db(), c, siteInput()),
      () => svc.listSites(db(), c),
      () => svc.getSettings(db(), c),
      () => svc.updateSettings(db(), c, { expectedVersion: 1, allowPriceDisplay: true }),
      () => svc.publishPlacement(db(), c, randomUUID(), { expectedVersion: 1, reason: "x" }),
      () => svc.unpublishPlacement(db(), c, randomUUID(), { expectedVersion: 1, reason: "x" }),
    ]) expect((await errOf(run())).code).toBe("FORBIDDEN");
  });
  it("rejects untrusted origins", async () => {
    const r = await call(sitesRoute.POST, "POST", "/x", { cookie: admin.cookie, body: siteInput(), origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });
});

describe("admin API", () => {
  it("creates, edits and publishes through routes with no-store responses", async () => {
    const created = await call(sitesRoute.POST, "POST", "/x", { cookie: admin.cookie, body: siteInput() });
    expect(created.status).toBe(201);
    noStore(created);
    const siteId = (await body<{ id: string }>(created)).data.id;
    const pl = await call(sitePlacementsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: wallInput() }, siteId);
    expect(pl.status).toBe(201);
    const pid = (await body<{ id: string; version: number }>(pl)).data;
    const blocked = await call(publishRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: pid.version, reason: "ok" } }, pid.id);
    expect(blocked.status).toBe(409);
    noStore(blocked);
    expect(Object.keys((await body(blocked)).error!.fields!)).toContain("readiness.RIGHTS");
    const bad = await call(sitePlacementsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { format: "WALL", publicSlug: "Bad Slug" } }, siteId);
    expect(bad.status).toBe(422);
    const settings = await call(settingsRoute.GET, "GET", "/x", { cookie: admin.cookie });
    noStore(settings);
    expect(Object.keys((await body(settings)).data).sort()).toEqual(["allowPriceDisplay", "contactEmail", "contactWhatsapp", "founderContent", "id", "termsVersion", "updatedAt", "updatedBy", "version"].sort());
  });

  it("returns 409 for a stale site, placement and settings version", async () => {
    const s = await svc.createSite(db(), ctx(), siteInput());
    await svc.updateSite(db(), ctx(), s.id, { expectedVersion: 1, area: "New area" });
    expect((await errOf(svc.updateSite(db(), ctx(), s.id, { expectedVersion: 1, area: "Other" }))).status).toBe(409);
    const p = await svc.createPlacement(db(), ctx(), s.id, wallInput());
    await svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: 1, publicTitle: "Changed" });
    const stale = await call(placementRoute.PATCH, "PATCH", "/x", { cookie: admin.cookie, body: { expectedVersion: 1, publicTitle: "Again" } }, p.id);
    expect(stale.status).toBe(409);
    const cur = await svc.getSettings(db(), ctx());
    const first = await svc.updateSettings(db(), ctx(), { expectedVersion: cur.version, termsVersion: "v1" });
    expect((await errOf(svc.updateSettings(db(), ctx(), { expectedVersion: cur.version, termsVersion: "v2" }))).status).toBe(409);
    expect(first.version).toBe(cur.version + 1);
  });

  it("rejects credential-like settings keys and duplicate slugs", async () => {
    expect((await errOf(svc.updateSettings(db(), ctx(), { expectedVersion: 1, resendApiKey: "x" }))).code).toBe("VALIDATION_ERROR");
    const s = await svc.createSite(db(), ctx(), siteInput());
    const slug = `dupe-${seq++}`;
    await svc.createPlacement(db(), ctx(), s.id, wallInput({ publicSlug: slug }));
    expect((await errOf(svc.createPlacement(db(), ctx(), s.id, wallInput({ publicSlug: slug })))).fields?.publicSlug).toBeDefined();
  });
});

describe("publish gate fails closed", () => {
  it("lists every missing item for an empty draft", async () => {
    const s = await svc.createSite(db(), ctx(), siteInput());
    const p = await svc.createPlacement(db(), ctx(), s.id, wallInput({ photoAssetRef: undefined, widthMm: undefined, heightMm: undefined }));
    const e = await errOf(publish(p.id, p.version));
    expect(e.code).toBe("PUBLISH_BLOCKED");
    expect(Object.keys(e.fields!).sort()).toEqual(["photo", "specs", ...REQUIRED_REQUIREMENTS.map((r) => `readiness.${r}`)].sort());
  });

  for (const requirement of REQUIRED_REQUIREMENTS) {
    it(`blocks when ${requirement} is missing, pending, expired or lacks a reason`, async () => {
      const s = await svc.createSite(db(), ctx(), siteInput());
      const p = await svc.createPlacement(db(), ctx(), s.id, wallInput());
      await verifyAll(s.id, null, [requirement]);
      expect(Object.keys((await errOf(publish(p.id, p.version))).fields!)).toEqual([`readiness.${requirement}`]);
      await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: requirement, status: "PENDING" }, undefined, deps);
      expect(Object.keys((await errOf(publish(p.id, p.version))).fields!)).toEqual([`readiness.${requirement}`]);
      const [rec] = (await database.db.select().from(readinessRecord).where(eq(readinessRecord.siteId, s.id))).filter((x) => x.requirementType === requirement);
      expect((await errOf(svc.upsertReadiness(db(), ctx(), s.id, { requirementType: requirement, status: "NOT_REQUIRED", expectedVersion: rec!.version }, undefined, deps))).fields?.notRequiredReason).toBeDefined();
      await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: requirement, status: "VERIFIED", validUntil: "2030-06-15", expectedVersion: rec!.version }, undefined, deps);
      const later = { ...deps, now: new Date("2030-07-01T00:00:00Z") };
      const e = await errOf(svc.publishPlacement(db(), ctx(), p.id, { expectedVersion: p.version, reason: "r" }, undefined, later));
      expect(Object.keys(e.fields!)).toEqual([`readiness.${requirement}`]);
    });
  }

  it("blocks on a missing photo file and an invalid photo reference", async () => {
    const { p } = await ready();
    const e = await errOf(svc.publishPlacement(db(), ctx(), p.id, { expectedVersion: p.version, reason: "r" }, undefined, { now: NOW, photoExists: async () => false }));
    expect(Object.keys(e.fields!)).toEqual(["photo"]);
    for (const bad of ["https://evil.example/a.jpg", "placements/../../etc/passwd", "../a.jpg"]) {
      expect((await errOf(svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: p.version, photoAssetRef: bad }))).fields?.photoAssetRef).toBeDefined();
    }
  });

  it("requires an explicit reason and the right version", async () => {
    const { p } = await ready();
    expect((await errOf(svc.publishPlacement(db(), ctx(), p.id, { expectedVersion: p.version }, undefined, deps))).fields?.reason).toBeDefined();
    expect((await errOf(publish(p.id, p.version + 5))).status).toBe(409);
  });

  it("publishes a complete placement, audits it and exposes it publicly", async () => {
    const { p, s } = await ready();
    const { placement: live } = await publish(p.id, p.version, "Documents reviewed");
    expect(live.state).toBe("READY");
    expect(live.readinessValidUntil?.toISOString()).toBe("2030-12-31T23:59:59.999Z");
    expect((await database.db.select().from(site).where(eq(site.id, s.id)))[0]!.state).toBe("READY");
    expect(await slugsPublic()).toContain(p.publicSlug);
    const audit = (await database.db.select().from(auditEvent)).filter((a) => a.entityId === p.id && a.action === "PLACEMENT_PUBLISHED");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({ reasonLength: "Documents reviewed".length });
    expect(JSON.stringify(audit[0]!.metadata)).not.toContain("Documents reviewed");
    expect((await errOf(publish(p.id, live.version))).code).toBe("INVALID_TRANSITION");
  });

  it("accepts NOT_REQUIRED with a reason and explicit no_expiry", async () => {
    const s = await svc.createSite(db(), ctx(), siteInput());
    const p = await svc.createPlacement(db(), ctx(), s.id, wallInput());
    await verifyAll(s.id, null, ["INSURANCE", "RIGHTS"]);
    await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: "INSURANCE", status: "NOT_REQUIRED", notRequiredReason: "Covered by host policy" }, undefined, deps);
    await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: "RIGHTS", status: "VERIFIED", noExpiry: true }, undefined, deps);
    const { placement: live } = await publish(p.id, p.version);
    expect(live.readinessValidUntil?.toISOString()).toBe("2030-12-31T23:59:59.999Z");
    expect(await slugsPublic()).toContain(p.publicSlug);
  });
});

describe("public visibility", () => {
  it("excludes expired approvals at query time without any write", async () => {
    const { p } = await ready();
    await publish(p.id, p.version);
    const before = (await database.db.select().from(placement).where(eq(placement.id, p.id)))[0]!;
    const after = new Date("2031-01-02T00:00:00Z");
    expect(await slugsPublic(after)).not.toContain(p.publicSlug);
    expect(await slugsPublic(new Date("2030-12-31T23:59:00Z"))).toContain(p.publicSlug);
    expect((await database.db.select().from(placement).where(eq(placement.id, p.id)))[0]).toEqual(before);
  });

  it("hides paused and archived placements and unpublish clears the live state", async () => {
    const { p } = await ready();
    const { placement: live } = await publish(p.id, p.version);
    const paused = await svc.unpublishPlacement(db(), ctx(), p.id, { expectedVersion: live.version, action: "pause", reason: "Wall repair" });
    expect(paused.placement.state).toBe("PAUSED");
    expect(await slugsPublic()).not.toContain(p.publicSlug);
    expect((await errOf(svc.unpublishPlacement(db(), ctx(), p.id, { expectedVersion: paused.placement.version, action: "pause", reason: "x" }))).code).toBe("INVALID_TRANSITION");
    const republished = await publish(p.id, paused.placement.version);
    const archived = await svc.unpublishPlacement(db(), ctx(), p.id, { expectedVersion: republished.placement.version, action: "archive", reason: "Removed" });
    expect(archived.placement.state).toBe("ARCHIVED");
    expect(await slugsPublic()).not.toContain(p.publicSlug);
    expect((await errOf(publish(p.id, archived.placement.version))).code).toBe("INVALID_TRANSITION");
  });

  it("pauses a live placement when a requirement is revoked", async () => {
    const { p, s } = await ready();
    await publish(p.id, p.version);
    const [rec] = (await database.db.select().from(readinessRecord).where(eq(readinessRecord.siteId, s.id))).filter((r) => r.requirementType === "SAFETY");
    const out = await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: "SAFETY", status: "REVOKED", expectedVersion: rec!.version }, undefined, deps);
    expect(out.pausedPlacementIds).toEqual([p.id]);
    expect(await slugsPublic()).not.toContain(p.publicSlug);
  });

  it("treats a placement with only no-expiry approvals (null summary) as eligible", async () => {
    const s = await svc.createSite(db(), ctx(), siteInput());
    const p = await svc.createPlacement(db(), ctx(), s.id, wallInput());
    for (const requirementType of REQUIRED_REQUIREMENTS) {
      await svc.upsertReadiness(db(), ctx(), s.id, { requirementType, status: "VERIFIED", noExpiry: true }, undefined, deps);
    }
    const { placement: live } = await publish(p.id, p.version);
    expect(live.readinessValidUntil).toBeNull();
    expect(await slugsPublic(new Date("2099-01-01T00:00:00Z"))).toContain(p.publicSlug);
  });

  it("hides a placement when a site-level record lapses even if a placement-level override satisfied the gate", async () => {
    const { p, s } = await ready();
    await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: "SAFETY", status: "VERIFIED", validUntil: "2035-12-31", placementId: p.id }, undefined, deps);
    await publish(p.id, p.version);
    expect(await slugsPublic(new Date("2031-06-01T00:00:00Z"))).not.toContain(p.publicSlug);
    expect(await slugsPublic(new Date("2030-06-01T00:00:00Z"))).toContain(p.publicSlug);
  });

  it("pauses every live placement of a site when a site-level record is revoked", async () => {
    const { p, s } = await ready();
    const p2 = await svc.createPlacement(db(), ctx(), s.id, wallInput());
    await publish(p.id, p.version);
    await publish(p2.id, p2.version);
    const [rec] = (await database.db.select().from(readinessRecord).where(eq(readinessRecord.siteId, s.id))).filter((r) => r.requirementType === "SAFETY" && r.placementId === null);
    const out = await svc.upsertReadiness(db(), ctx(), s.id, { requirementType: "SAFETY", status: "REVOKED", expectedVersion: rec!.version }, undefined, deps);
    expect([...out.pausedPlacementIds].sort()).toEqual([p.id, p2.id].sort());
    const slugs = await slugsPublic();
    expect(slugs).not.toContain(p.publicSlug);
    expect(slugs).not.toContain(p2.publicSlug);
  });

  it("hides everything when the inventory flag is off and exposes no private fields", async () => {
    const { p } = await ready();
    await publish(p.id, p.version);
    const list = await call(publicList.GET, "GET", "/api/v1/placements?format=WALL");
    expect(list.headers.get("cache-control")).toBe("no-store");
    const text = JSON.stringify(await list.json());
    expect(text).toContain(p.publicSlug);
    expect(text).not.toMatch(/PRIVATE|SYNTHETIC internal|privateAddress|privateContact|privateNotes|readiness/i);
    const detail = await publicDetail.GET(new Request("http://localhost/x"), { params: Promise.resolve({ slug: p.publicSlug }) });
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toBe("no-store");
    const found = await findPublicPlacementBySlug(p.publicSlug, { inventoryEnabled: true, now: NOW });
    expect(JSON.stringify(found)).not.toMatch(/PRIVATE|SYNTHETIC internal/);
    process.env.ENABLE_PUBLIC_INVENTORY = "false";
    try {
      expect((await listPublicCatalog({}, {})).items).toEqual([]);
      expect(await findPublicPlacementBySlug(p.publicSlug)).toBeNull();
      const res = await publicDetail.GET(new Request("http://localhost/x"), { params: Promise.resolve({ slug: p.publicSlug }) });
      expect(res.status).toBe(404);
    } finally {
      process.env.ENABLE_PUBLIC_INVENTORY = "true";
    }
  });

  it("filters by format and area, paginates, and shows price only when approved and allowed", async () => {
    const s = await svc.createSite(db(), ctx(), siteInput({ area: "SYNTHETIC Filter Area" }));
    await verifyAll(s.id);
    const wall = await svc.createPlacement(db(), ctx(), s.id, wallInput({ pricePesewas: 250000, pricePublishApproved: true }));
    const screen = await svc.createPlacement(db(), ctx(), s.id, { format: "SCREEN", publicSlug: `scr-${++seq}`, publicTitle: "SYNTHETIC screen", photoAssetRef: "placements/synthetic.jpg", resolutionWidthPx: 1920, resolutionHeightPx: 1080, orientation: "LANDSCAPE", operatingHoursSpec: { summary: "SYNTHETIC hours" }, capacity: 2 });
    await publish(wall.id, wall.version);
    await publish(screen.id, screen.version);
    const pub = (q: object) => queryCatalogPage(database.db as never, NOW, q);
    expect((await pub({ format: "SCREEN", area: "synthetic filter area" })).items.map((i) => i.slug)).toEqual([screen.publicSlug]);
    const page1 = await pub({ area: "SYNTHETIC Filter Area", limit: 1 });
    expect(page1.items).toHaveLength(1);
    const page2 = await pub({ area: "SYNTHETIC Filter Area", limit: 1, cursor: page1.nextCursor! });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]!.slug).not.toBe(page1.items[0]!.slug);
    expect((await pub({ format: "WALL", area: "SYNTHETIC Filter Area" })).items[0]!.indicativePrice).toBeNull();
    const cur = await svc.getSettings(db(), ctx());
    await svc.updateSettings(db(), ctx(), { expectedVersion: cur.version, allowPriceDisplay: true });
    expect((await pub({ format: "WALL", area: "SYNTHETIC Filter Area" })).items[0]!.indicativePrice).toEqual({ pesewas: 250000, currency: "GHS" });
    expect((await pub({ format: "SCREEN", area: "SYNTHETIC Filter Area" })).items[0]!.screen).toMatchObject({ screens: 2, operatingHours: "SYNTHETIC hours" });
  });
});

describe("stale placement links", () => {
  it("returns a field error on lead submit once the placement is no longer public", async () => {
    const { p } = await ready();
    const { placement: live } = await publish(p.id, p.version);
    const env = parseEnv({ APP_ENV: "development", APP_URL: "https://keryx.example", NEXT_PUBLIC_SITE_URL: "https://keryx.example", DATABASE_URL: "postgres://unused", ENABLE_PUBLIC_LEADS: "true", ENABLE_PUBLIC_INVENTORY: "true", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA", NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA", RATE_LIMIT_HMAC_SECRET: "r".repeat(40) });
    await svc.unpublishPlacement(db(), ctx(), p.id, { expectedVersion: live.version, action: "pause", reason: "Closed" });
    const request = new Request("https://keryx.example/api/v1/leads", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://keryx.example", "x-real-ip": "10.9.9.9", "idempotency-key": `stale-${randomUUID()}` },
      body: JSON.stringify({ type: "ADVERTISER", name: "SYNTHETIC A", organization: "SYNTHETIC B", email: "stale@example.test", interest: "WALL", placementId: p.id, privacyAcknowledged: true, privacyVersion: "v1", captchaToken: "TEST_ONLY" }),
    });
    const res = await createLead(request, { env: () => env, db: () => database.db, logSink: () => undefined });
    expect(res.status).toBe(422);
    expect((res.body as { error: { fields: Record<string, string> } }).error.fields.placementId).toMatch(/no longer available/);
  });
});

describe("audit and concurrency", () => {
  it("stores no private data in audit metadata", async () => {
    const { p } = await ready();
    await svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: p.version, publicSummary: "SYNTHETIC summary text" });
    const rows = await database.db.select().from(auditEvent);
    expect(rows.length).toBeGreaterThan(5);
    expect(JSON.stringify(rows.map((r) => r.metadata))).not.toMatch(/PRIVATE|SYNTHETIC summary|SYNTHETIC internal|@example/);
  });

  it("serializes concurrent publish attempts so exactly one succeeds", async () => {
    const { p } = await ready();
    const results = await Promise.allSettled([publish(p.id, p.version), publish(p.id, p.version)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((loser.reason as AdminError).status).toBe(409);
  });

  it("serializes a concurrent edit and publish on the same version", async () => {
    const { p } = await ready();
    const results = await Promise.allSettled([publish(p.id, p.version), svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: p.version, publicTitle: "Edited" }, undefined, deps)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("withdraws price approval when the amount changes on an approved live placement", async () => {
    const { p } = await ready({ pricePesewas: 250000, pricePublishApproved: true });
    const { placement: live } = await publish(p.id, p.version);
    const cur = await svc.getSettings(db(), ctx());
    await svc.updateSettings(db(), ctx(), { expectedVersion: cur.version, allowPriceDisplay: true });
    const price = async () => (await queryCatalogPage(database.db as never, NOW)).items.find((i) => i.slug === p.publicSlug)!.indicativePrice;
    expect(await price()).toEqual({ pesewas: 250000, currency: "GHS" });
    const edited = await svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: live.version, pricePesewas: 900000 }, undefined, deps);
    expect(edited.pricePublishApproved).toBe(false);
    expect(await price()).toBeNull();
    const reapproved = await svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: edited.version, pricePesewas: 950000, pricePublishApproved: true }, undefined, deps);
    expect(reapproved.pricePublishApproved).toBe(true);
    expect(await price()).toEqual({ pesewas: 950000, currency: "GHS" });
    const same = await svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: reapproved.version, publicSummary: "SYNTHETIC text" }, undefined, deps);
    expect(same.pricePublishApproved).toBe(true);
  });

  it("serializes concurrent readiness upserts on the same record", async () => {
    const { s } = await ready();
    const [rec] = (await database.db.select().from(readinessRecord).where(eq(readinessRecord.siteId, s.id))).filter((r) => r.requirementType === "SAFETY");
    const input = { requirementType: "SAFETY", status: "VERIFIED", validUntil: "2031-12-31", expectedVersion: rec!.version };
    const results = await Promise.allSettled([svc.upsertReadiness(db(), ctx(), s.id, input, undefined, deps), svc.upsertReadiness(db(), ctx(), s.id, input, undefined, deps)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((loser.reason as AdminError).status).toBe(409);
  });

  it("refuses an edit that would leave a live placement incomplete", async () => {
    const { p } = await ready();
    const { placement: live } = await publish(p.id, p.version);
    const e = await errOf(svc.updatePlacement(db(), ctx(), p.id, { expectedVersion: live.version, widthMm: null }, undefined, deps));
    expect(e.code).toBe("PUBLISH_BLOCKED");
  });
});
