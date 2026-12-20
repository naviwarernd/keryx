import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertPreviewSeedAllowed, assertSeedAllowed, seedDevelopment, SeedRefusedError } from "../../src/db/seed";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";

let database: TestDatabase;
beforeAll(async () => {
  database = await createMigratedDatabase();
});
afterAll(async () => {
  await database.drop();
});

const counts = async () =>
  (
    await database.pool.query(
      `SELECT (SELECT count(*) FROM site)::int AS sites, (SELECT count(*) FROM placement)::int AS placements,
              (SELECT count(*) FROM lead)::int AS leads, (SELECT count(*) FROM readiness_record)::int AS readiness,
              (SELECT count(*) FROM public_settings)::int AS settings`,
    )
  ).rows[0];

describe("development seed", () => {
  it("refuses production, preview and unset APP_ENV without touching the database", async () => {
    for (const env of [{ APP_ENV: "production" }, { APP_ENV: "preview" }, {}]) {
      expect(() => assertSeedAllowed(env)).toThrow(SeedRefusedError);
    }
    expect((await counts()).sites).toBe(0);
  });

  it("seeds synthetic, unpublished data and is idempotent", async () => {
    assertSeedAllowed({ APP_ENV: "development" });
    await seedDevelopment(database.db);
    const first = await counts();
    expect(first).toEqual({ sites: 2, placements: 2, leads: 2, readiness: 2, settings: 1 });
    await seedDevelopment(database.db);
    expect(await counts()).toEqual(first);
  });

  it("contains only clearly synthetic, draft, unpublished, unpriced data", async () => {
    const placements = (await database.pool.query(`SELECT state, published_at, price_pesewas, price_publish_approved, public_title FROM placement`)).rows;
    for (const p of placements) {
      expect(p).toMatchObject({ state: "DRAFT", published_at: null, price_pesewas: null, price_publish_approved: false });
      expect(p.public_title).toMatch(/^SYNTHETIC/);
    }
    const sites = (await database.pool.query(`SELECT state, published_at, public_title FROM site`)).rows;
    for (const s of sites) expect(s).toMatchObject({ state: "DRAFT", published_at: null });
    const leads = (await database.pool.query(`SELECT name, normalized_email FROM lead`)).rows;
    for (const l of leads) {
      expect(l.name).toMatch(/^SYNTHETIC/);
      expect(l.normalized_email).toMatch(/@example\.test$/);
    }
    const readiness = (await database.pool.query(`SELECT DISTINCT status FROM readiness_record`)).rows;
    expect(readiness).toEqual([{ status: "PENDING" }]);
  });
});

describe("preview seed guard against the disposable database", () => {
  it("seeds only when every guard passes, using the real database name as the label", async () => {
    const guarded = { APP_ENV: "preview", SEED_CONFIRM_SYNTHETIC: "yes", DATABASE_URL: database.url };
    expect(() => assertPreviewSeedAllowed({ ...guarded, SEED_CONFIRM_SYNTHETIC: undefined }, database.name)).toThrow(SeedRefusedError);
    expect(() => assertPreviewSeedAllowed({ ...guarded, APP_ENV: "production" }, database.name)).toThrow(SeedRefusedError);
    expect(() => assertPreviewSeedAllowed(guarded, "some_other_database")).toThrow(SeedRefusedError);
    // The disposable database name is keryx_test_<hex>, so the "test" allowlist rule applies.
    assertPreviewSeedAllowed(guarded, database.name);
    await seedDevelopment(database.db);
    expect((await counts()).sites).toBe(2);
  });
});
