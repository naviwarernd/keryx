import { requireMigrationUrl, runMigrations } from "../src/db/migrate";

async function main(): Promise<void> {
  await runMigrations(requireMigrationUrl());
  console.log("Migrations applied.");
}

main().catch((error: unknown) => {
  // Report the message only: connection strings must never be printed.
  console.error(`Migration failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exit(1);
});
