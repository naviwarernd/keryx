import { rehearseMigrations } from "../src/db/rehearsal";

/**
 * Rehearses the migration upgrade path and backup/restore in disposable databases.
 * Needs a THROWAWAY PostgreSQL whose role has CREATEDB, given as TEST_DATABASE_URL (the same variable the
 * integration tests use). Never point it at a shared, preview or production database. Prints step results only.
 */
async function main(): Promise<void> {
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) throw new Error("TEST_DATABASE_URL is required (a throwaway PostgreSQL with a CREATEDB role). The embedded variant runs inside `pnpm test:integration`.");
  const steps = await rehearseMigrations(adminUrl);
  for (const step of steps) console.log(`${step.status === "ok" ? "OK" : "NOT VERIFIED"}: ${step.name}${step.detail ? ` (${step.detail})` : ""}`);
  if (steps.some((s) => s.status === "NOT VERIFIED")) console.log("NOT VERIFIED: pg_dump unavailable. Backup and restore was not exercised.");
}

main().catch((error: unknown) => {
  // Message only: connection strings must never be printed.
  console.error(`Rehearsal failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exit(1);
});
