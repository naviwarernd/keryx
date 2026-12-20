import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
const baseURL = `http://127.0.0.1:${PORT}`;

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
      name: "chromium",
      use: { ...devices["Desktop Chrome"], launchOptions: { executablePath } },
    },
  ],
  webServer: {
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
});
