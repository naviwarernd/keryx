/**
 * Starts the pilot journey app for Playwright (see playwright.config.ts): the same disposable database, build and
 * test-only session setup as scripts/e2e-leads-server.ts, with its own port (E2E_PILOT_PORT, default 3105; 3104 is taken by the fail-closed production spec), build folder
 * and info file. Flags: public leads, public inventory and ENABLE_PILOT_PORTAL on, APP_ENV=test, CREATIVE_STORAGE_MODE=test
 * (in-memory private store and test scanner), no network. Everything is synthetic and test-only; nothing is enabled in production.
 * A separate app keeps the serial journey in tests/e2e/pilot away from the rate limits and data of the parallel catalog suite.
 */
process.env.E2E_LEADS_PORT = process.env.E2E_PILOT_PORT ?? "3105";
process.env.E2E_DIST_DIR = ".next-e2e-pilot";
process.env.E2E_DB_INFO_FILE = ".e2e-pilot-db.json";
process.env.E2E_ENABLE_INVENTORY = "true";

void import("./e2e-leads-server");
