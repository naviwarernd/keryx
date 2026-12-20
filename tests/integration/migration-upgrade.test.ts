import { describe, expect, it } from "vitest";
import { findPgTool, migrationsPrefix, rehearseMigrations } from "../../src/db/rehearsal";
import { adminUrl } from "./helpers/database";

describe("migration upgrade and backup/restore rehearsal", () => {
  it("applies fully, upgrades 0000 to 0001 with data preserved, and rehearses backup/restore when pg_dump exists", async () => {
    const steps = await rehearseMigrations(adminUrl());
    expect(steps.map((s) => s.name)).toEqual([
      "apply all migrations to an empty database",
      "upgrade 0000 to 0001 with synthetic rows",
      "backup and restore (pg_dump to pg_restore)",
    ]);
    expect(steps[0]!.status).toBe("ok");
    expect(steps[1]!.status).toBe("ok");
    const tools = findPgTool("pg_dump") && findPgTool("pg_restore");
    expect(steps[2]!.status).toBe(tools ? "ok" : "NOT VERIFIED");
    if (!tools) console.log("NOT VERIFIED: pg_dump unavailable. Backup and restore was not exercised.");
  }, 60_000);

  it("builds a journal-ordered prefix of the migrations", () => {
    const prefix = migrationsPrefix(1);
    try {
      expect(prefix.folder).toContain("keryx-migrations-");
    } finally {
      prefix.cleanup();
    }
    expect(() => migrationsPrefix(0)).toThrow();
    expect(() => migrationsPrefix(99)).toThrow();
  });
});
