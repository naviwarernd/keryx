import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryPublicPlacements } from "../../src/lib/catalog";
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
    await placement(ready, "no-expiry", { validUntil: null });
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
});
