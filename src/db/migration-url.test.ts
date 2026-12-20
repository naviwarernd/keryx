import { describe, expect, it } from "vitest";
import { resolveMigrationUrl } from "./migration-url";

describe("resolveMigrationUrl", () => {
  it("returns the configured URL", () => {
    expect(resolveMigrationUrl(["migrate"], { DATABASE_MIGRATION_URL: "postgres://u:p@h/db" })).toBe("postgres://u:p@h/db");
  });

  it("fails naming the variable, never a value, for commands that connect", () => {
    expect(() => resolveMigrationUrl(["push"], {})).toThrow(/DATABASE_MIGRATION_URL/);
    expect(() => resolveMigrationUrl(["migrate"], { DATABASE_MIGRATION_URL: "" })).toThrow(/DATABASE_MIGRATION_URL/);
  });

  it("allows offline commands without a URL", () => {
    expect(() => resolveMigrationUrl(["generate", "--name", "x"], {})).not.toThrow();
    expect(() => resolveMigrationUrl(["check"], {})).not.toThrow();
  });
});
