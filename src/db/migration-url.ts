/** Commands that read the schema only and never open a connection. */
const OFFLINE_COMMANDS = new Set(["generate", "check", "up"]);

/**
 * Resolves the drizzle-kit connection string from DATABASE_MIGRATION_URL.
 * Offline commands (generate, check) work without it; anything else fails naming the variable only.
 */
export function resolveMigrationUrl(argv: readonly string[], env: Record<string, string | undefined>): string {
  const url = env.DATABASE_MIGRATION_URL;
  if (url) return url;
  const command = argv.find((arg) => !arg.startsWith("-") && /^[a-z:]+$/.test(arg) && arg !== "drizzle-kit");
  if (command && OFFLINE_COMMANDS.has(command)) return "postgres://offline.invalid/unused";
  throw new Error("DATABASE_MIGRATION_URL is required for this drizzle-kit command (direct, migration-only connection string).");
}
