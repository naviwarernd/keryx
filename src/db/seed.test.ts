import { describe, expect, it } from "vitest";
import { assertPreviewSeedAllowed, assertSeedAllowed, parseDatabaseLabel, SeedRefusedError } from "./seed";

describe("assertSeedAllowed", () => {
  it("allows only APP_ENV=development", () => {
    expect(() => assertSeedAllowed({ APP_ENV: "development" })).not.toThrow();
  });

  it.each(["production", "preview", "test", "", "staging"])("refuses APP_ENV=%j", (value) => {
    expect(() => assertSeedAllowed({ APP_ENV: value })).toThrow(SeedRefusedError);
  });

  it("refuses when APP_ENV is unset", () => {
    expect(() => assertSeedAllowed({})).toThrow(/unset/);
  });

  it("refuses NODE_ENV=production even with APP_ENV=development", () => {
    expect(() => assertSeedAllowed({ APP_ENV: "development", NODE_ENV: "production" })).toThrow(SeedRefusedError);
  });
});

describe("assertPreviewSeedAllowed", () => {
  const url = (name: string, host = "db.example.test") => `postgres://u:p@${host}/${name}`; // secret-scan: allow synthetic fixture
  const ok = { APP_ENV: "preview", SEED_CONFIRM_SYNTHETIC: "yes", DATABASE_URL: url("keryx_preview") };

  it("allows a confirmed preview database whose label matches", () => {
    expect(() => assertPreviewSeedAllowed(ok, "keryx_preview")).not.toThrow();
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("keryx_dev") }, "keryx_dev")).not.toThrow();
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("keryx_test_1") }, "keryx_test_1")).not.toThrow();
  });

  it.each(["development", "production", "test", "", "staging"])("refuses APP_ENV=%j", (value) => {
    expect(() => assertPreviewSeedAllowed({ ...ok, APP_ENV: value }, "keryx_preview")).toThrow(/APP_ENV/);
  });

  it("refuses an unset APP_ENV", () => {
    expect(() => assertPreviewSeedAllowed({ ...ok, APP_ENV: undefined }, "keryx_preview")).toThrow(/unset/);
  });

  it.each([undefined, "", "YES", "true", "y"])("refuses SEED_CONFIRM_SYNTHETIC=%j", (value) => {
    expect(() => assertPreviewSeedAllowed({ ...ok, SEED_CONFIRM_SYNTHETIC: value }, "keryx_preview")).toThrow(/SEED_CONFIRM_SYNTHETIC/);
  });

  it("refuses a missing or mismatched label", () => {
    expect(() => assertPreviewSeedAllowed(ok, undefined)).toThrow(/database-label/);
    expect(() => assertPreviewSeedAllowed(ok, "  ")).toThrow(/database-label/);
    expect(() => assertPreviewSeedAllowed(ok, "other_preview")).toThrow(/does not match/);
  });

  it("accepts a label equal to the host when the database name is allowed", () => {
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("keryx_preview", "preview-db.example.test") }, "preview-db.example.test")).not.toThrow();
  });

  it("refuses names that are not preview, test or dev, and names containing prod", () => {
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("neondb") }, "neondb")).toThrow(/preview/);
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("keryx_prod") }, "keryx_prod")).toThrow(/prod/);
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("keryx_preview_prod") }, "keryx_preview_prod")).toThrow(/prod/);
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: url("keryx_preview", "prod-db.example.test") }, "keryx_preview")).toThrow(/prod/);
  });

  it("refuses a missing or unparsable DATABASE_URL", () => {
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: undefined }, "keryx_preview")).toThrow(/DATABASE_URL/);
    expect(() => assertPreviewSeedAllowed({ ...ok, DATABASE_URL: "not a url" }, "keryx_preview")).toThrow(/DATABASE_URL/);
  });

  it("never includes the connection string in a refusal", () => {
    const secretUrl = "postgres://user:hunter2hunter2@db.example.test/neondb"; // secret-scan: allow synthetic fixture
    try {
      assertPreviewSeedAllowed({ ...ok, DATABASE_URL: secretUrl }, "neondb");
    } catch (error) {
      expect((error as Error).message).not.toMatch(/hunter2|postgres:\/\//);
      return;
    }
    throw new Error("expected refusal");
  });

  it("keeps db:seed development-only", () => {
    expect(() => assertSeedAllowed({ APP_ENV: "preview", SEED_CONFIRM_SYNTHETIC: "yes" })).toThrow(SeedRefusedError);
  });
});

describe("parseDatabaseLabel", () => {
  it("reads both argument forms and falls back to the environment", () => {
    expect(parseDatabaseLabel(["--database-label=a"], {})).toBe("a");
    expect(parseDatabaseLabel(["--database-label", "b"], {})).toBe("b");
    expect(parseDatabaseLabel([], { SEED_DATABASE_LABEL: "c" })).toBe("c");
    expect(parseDatabaseLabel([], {})).toBeUndefined();
  });
});
