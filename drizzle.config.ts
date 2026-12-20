import { defineConfig } from "drizzle-kit";
import { resolveMigrationUrl } from "./src/db/migration-url";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema",
  out: "./drizzle",
  dbCredentials: { url: resolveMigrationUrl(process.argv.slice(2), process.env) },
  strict: true,
  verbose: true,
});
