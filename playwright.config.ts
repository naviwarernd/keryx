import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const baseURL = `http://127.0.0.1:${PORT}`;
// Second app: leads enabled, own build and own disposable PostgreSQL (scripts/e2e-leads-server.ts).
const LEADS_PORT = Number(process.env.E2E_LEADS_PORT ?? 3101);
const leadsBaseURL = `http://127.0.0.1:${LEADS_PORT}`;
// Third app: public inventory enabled, own build and own disposable PostgreSQL (scripts/e2e-catalog-server.ts).
const CATALOG_PORT = Number(process.env.E2E_CATALOG_PORT ?? 3102);
const catalogBaseURL = `http://127.0.0.1:${CATALOG_PORT}`;
// Fourth app: APP_ENV=production, flags off, no database (scripts/e2e-production-server.ts). Request API only.
const PRODUCTION_PORT = Number(process.env.E2E_PRODUCTION_PORT ?? 3103);
const productionBaseURL = `http://127.0.0.1:${PRODUCTION_PORT}`;
// Fifth app: the full pilot journey, leads, inventory and portal on, own build and own disposable PostgreSQL (scripts/e2e-pilot-server.ts).
const PILOT_PORT = Number(process.env.E2E_PILOT_PORT ?? 3105);
const pilotBaseURL = `http://127.0.0.1:${PILOT_PORT}`;

// Optional: use an already installed Chromium (for example in a sandbox that cannot download browsers).
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined;

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    {
      // Flags off, no database: the disabled-mode suite.
      name: "chromium",
      testIgnore: ["**/leads/**", "**/catalog/**", "**/production/**", "**/pilot/**"],
      use: { ...devices["Desktop Chrome"], launchOptions: { executablePath } },
    },
    {
      // Runs first, while the disposable database has no leads, to prove the honest empty states.
      name: "chromium-leads-empty",
      testMatch: "**/leads/empty/*.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: leadsBaseURL, launchOptions: { executablePath } },
    },
    {
      name: "chromium-leads",
      testMatch: "**/leads/**/*.spec.ts",
      testIgnore: "**/leads/empty/**",
      dependencies: ["chromium-leads-empty"],
      use: { ...devices["Desktop Chrome"], baseURL: leadsBaseURL, launchOptions: { executablePath } },
    },
    {
      // Runs first, while the catalog database has no sites, to prove the honest empty states.
      name: "chromium-catalog-empty",
      testMatch: "**/catalog/empty/*.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: catalogBaseURL, launchOptions: { executablePath } },
    },
    {
      name: "chromium-catalog",
      testMatch: "**/catalog/*.spec.ts",
      dependencies: ["chromium-catalog-empty"],
      use: { ...devices["Desktop Chrome"], baseURL: catalogBaseURL, launchOptions: { executablePath } },
    },
    {
      name: "chromium-production",
      testMatch: "**/production/*.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: productionBaseURL, launchOptions: { executablePath } },
    },
    {
      // Serial pilot journey and negative-path journeys on synthetic fixtures (test-only sessions, test storage adapter).
      name: "chromium-pilot",
      testMatch: "**/pilot/*.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: pilotBaseURL, launchOptions: { executablePath } },
    },
  ],
  webServer: [{
    // Production build served with a non-production APP_ENV so noindex is asserted, and with all flags off.
    command: `pnpm build && pnpm start --port ${PORT} --hostname 127.0.0.1`,
    url: baseURL,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
    env: {
      APP_ENV: "preview",
      NEXT_PUBLIC_SITE_URL: baseURL,
      ENABLE_PUBLIC_INVENTORY: "false",
      ENABLE_PUBLIC_LEADS: "false",
      NEXT_PUBLIC_CONTACT_EMAIL: "",
      NEXT_PUBLIC_WHATSAPP_NUMBER: "",
    },
  },
  {
    command: "pnpm exec tsx scripts/e2e-leads-server.ts",
    url: leadsBaseURL,
    timeout: 360_000,
    // A leftover server would point at a database this run cannot read, so never reuse it.
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    stdout: "pipe",
    stderr: "pipe",
  },
  {
    command: "pnpm exec tsx scripts/e2e-catalog-server.ts",
    url: catalogBaseURL,
    timeout: 360_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    stdout: "pipe",
    stderr: "pipe",
  },
  {
    command: "pnpm exec tsx scripts/e2e-pilot-server.ts",
    url: pilotBaseURL,
    timeout: 360_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    stdout: "pipe",
    stderr: "pipe",
  },
  {
    command: "pnpm exec tsx scripts/e2e-production-server.ts",
    // /api/health answers 503 without a database, so readiness is probed on robots.txt.
    url: `${productionBaseURL}/robots.txt`,
    timeout: 360_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    stdout: "pipe",
    stderr: "pipe",
  }],
});
