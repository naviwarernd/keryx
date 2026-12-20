import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryPublicPlacements } from "../../src/lib/catalog";
import { buildSitemap } from "../../src/lib/sitemap";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { insertPlacement, insertSite } from "./helpers/fixtures";

let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

const now = new Date("2030-06-01T12:00:00Z");
const future = "2030-12-01T00:00:00Z";
const past = "2030-01-01T00:00:00Z";
const published = "2029-01-01T00:00:00Z";
const wallSpecs = { width_mm: 3000, height_mm: 2000 };

async function site(state: string, publishedAt: string | null = published): Promise<string> {
  const id = await insertSite(database.pool);
  await database.pool.query(`UPDATE site SET state = $1, published_at = $2, private_address = 'PRIVATE ADDR', private_contact = 'PRIVATE CONTACT' WHERE id = $3`, [state, publishedAt, id]);
  return id;
}

async function placement(siteId: string, slug: string, o: { state?: string; publishedAt?: string | null; verifiedAt?: string | null; validUntil?: string | null } = {}) {
  await insertPlacement(database.pool, siteId, {
    public_slug: slug,
    public_title: `Title ${slug}`,
    state: o.state ?? "READY",
    published_at: o.publishedAt === undefined ? published : o.publishedAt,
    readiness_verified_at: o.verifiedAt === undefined ? published : o.verifiedAt,
    readiness_valid_until: o.validUntil === undefined ? future : o.validUntil,
    ...wallSpecs,
  });
}

describe("queryPublicPlacements", () => {
  it("returns only fully eligible placements and never private site columns", async () => {
    const ready = await site("READY");
    await placement(ready, "eligible");
    await placement(ready, "draft", { state: "DRAFT", publishedAt: null });
    await placement(ready, "paused", { state: "PAUSED" });
    await placement(ready, "unpublished", { publishedAt: null });
    await placement(ready, "unverified", { verifiedAt: null });
    await placement(ready, "expired", { validUntil: past });
    const draftSite = await site("DRAFT", null);
    await placement(draftSite, "site-draft");
    const pausedSite = await site("PAUSED");
    await placement(pausedSite, "site-paused");
    const unpublishedSite = await site("READY", null);
    await placement(unpublishedSite, "site-unpublished");

    const rows = await queryPublicPlacements(database.db, now);
    expect(rows.map((r) => r.slug)).toEqual(["eligible"]);
    expect(Object.keys(rows[0]!).sort()).toEqual(["area", "city", "format", "id", "slug", "summary", "title"]);
    expect(JSON.stringify(rows)).not.toMatch(/PRIVATE/);
  });

  it("treats a null expiry summary as explicit no-expiry, but a lapsed verified record still hides it", async () => {
    const ready = await site("READY");
    await placement(ready, "no-expiry", { validUntil: null });
    expect((await queryPublicPlacements(database.db, now)).map((r) => r.slug)).toContain("no-expiry");
    const pl = (await database.pool.query<{ id: string }>(`SELECT id FROM placement WHERE public_slug = 'no-expiry'`)).rows[0]!.id;
    const staffId = (await database.pool.query<{ id: string }>(`INSERT INTO "user" (id, name, email, email_verified) VALUES ('u_exp', 'S', 'exp@example.test', true) RETURNING id`)).rows[0]!.id;
    await database.pool.query(`INSERT INTO staff (user_id, role) VALUES ($1, 'ADMIN')`, [staffId]);
    await database.pool.query(
      `INSERT INTO readiness_record (site_id, placement_id, requirement_type, status, verified_by, verified_at, valid_until) SELECT site_id, id, 'RIGHTS', 'VERIFIED', $1, $2, $3 FROM placement WHERE id = $4`,
      [staffId, published, past, pl],
    );
    expect((await queryPublicPlacements(database.db, now)).map((r) => r.slug)).not.toContain("no-expiry");
  });
});

describe("sitemap placements", () => {
  it("includes an eligible placement and excludes unpublished and expired ones", async () => {
    const ready = await site("READY");
    await placement(ready, "sitemap-eligible");
    await placement(ready, "sitemap-unpublished", { publishedAt: null });
    await placement(ready, "sitemap-expired", { validUntil: past });
    const slugs = (await queryPublicPlacements(database.db, now)).map((p) => p.slug);
    const urls = buildSitemap("https://keryx.example", slugs).map((e) => e.url);
    expect(urls).toContain("https://keryx.example/locations/sitemap-eligible");
    expect(urls).not.toContain("https://keryx.example/locations/sitemap-unpublished");
    expect(urls).not.toContain("https://keryx.example/locations/sitemap-expired");
  });
});
