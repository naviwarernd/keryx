import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findPgTool, migrationsPrefix, rehearseMigrations } from "../../src/db/rehearsal";
import { adminUrl } from "./helpers/database";

describe("migration upgrade and backup/restore rehearsal", () => {
  it("applies fully, upgrades 0000 and the v0.11.0 schema (0000+0001) with data preserved, and rehearses backup/restore when pg_dump exists", async () => {
    const steps = await rehearseMigrations(adminUrl());
    expect(steps.map((s) => s.name)).toEqual([
      "apply all migrations to an empty database",
      "upgrade 0000 to the latest migration with synthetic rows",
      "upgrade v0.11.0 (0000+0001) to Release B with synthetic rows",
      "seed synthetic Release B rows after the upgrade and verify constraints",
      "backup and restore (pg_dump to pg_restore)",
    ]);
    expect(steps[0]!.status).toBe("ok");
    expect(steps[1]!.status).toBe("ok");
    const tools = findPgTool("pg_dump") && findPgTool("pg_restore");
    expect(steps[2]!.status).toBe("ok");
    expect(steps[3]!.status).toBe("ok");
    expect(steps[4]!.status).toBe(tools ? "ok" : "NOT VERIFIED");
    if (!tools) console.log("NOT VERIFIED: pg_dump unavailable. Backup and restore was not exercised.");
  }, 60_000);

  it("builds a journal-ordered prefix of the migrations", () => {
    const prefix = migrationsPrefix(2);
    try {
      expect(prefix.folder).toContain("keryx-migrations-");
      expect(readdirSync(prefix.folder).filter((f) => f.endsWith(".sql"))).toEqual(["0000_release_a_schema.sql", "0001_append_only_and_immutability.sql"]);
    } finally {
      prefix.cleanup();
    }
    expect(() => migrationsPrefix(0)).toThrow();
    expect(() => migrationsPrefix(99)).toThrow();
  });

  it("migrations 0000 and 0001 still equal the v0.11.0 Release A schema (skipped when the tag is not present, for example in a shallow clone)", () => {
    const tag = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/tags/v0.11.0"], { encoding: "utf8" });
    if (tag.status !== 0) {
      console.log("NOT VERIFIED: git tag v0.11.0 not present; the Release A migration files were not compared with the tag.");
      return;
    }
    const diff = spawnSync("git", ["diff", "--quiet", "v0.11.0", "--", "drizzle/0000_release_a_schema.sql", "drizzle/0001_append_only_and_immutability.sql"]);
    expect(diff.status).toBe(0);
  });
});
