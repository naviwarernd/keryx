/**
 * Starts the catalog-enabled app for Playwright (see playwright.config.ts): the same disposable database,
 * build and session setup as scripts/e2e-leads-server.ts, but with ENABLE_PUBLIC_INVENTORY=true, its own
 * port, build folder and info file. Everything here is synthetic and test-only.
 */
process.env.E2E_LEADS_PORT = process.env.E2E_CATALOG_PORT ?? "3102";
process.env.E2E_DIST_DIR = ".next-e2e-catalog";
process.env.E2E_DB_INFO_FILE = ".e2e-catalog-db.json";
process.env.E2E_ENABLE_INVENTORY = "true";

void import("./e2e-leads-server");
