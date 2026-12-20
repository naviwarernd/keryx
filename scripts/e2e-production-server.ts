/**
 * Starts a production-mode app for Playwright (see playwright.config.ts, project chromium-production).
 *
 * Builds a separate copy of the app (own NEXT_DIST_DIR) with APP_ENV=production and serves it on
 * E2E_PRODUCTION_PORT over plain http. Specs use the request API only, never a browser page: the production
 * CSP carries upgrade-insecure-requests, so a browser would try to load subresources over https.
 *
 * Limits: the app believes its origin is https://keryx.example.test, but it is reached at 127.0.0.1 over http,
 * so there is no TLS and no proxy. HSTS is emitted by the app headers and asserted as a header only (browsers
 * ignore it on http). No database: ENABLE_PUBLIC_LEADS and ENABLE_PUBLIC_INVENTORY are false, so only /api/health
 * touches one, and it reports db:false with 503.
 *
 * Placeholders only: the Resend values below are fake. Nothing is delivered because public leads are off and
 * no outbox worker runs. After a successful build it writes .e2e-production-info.json (gitignored) with the
 * dist dir and port, which the fail-closed spec uses to start a second, misconfigured server from the same build.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.E2E_PRODUCTION_PORT ?? 3103);
const DIST_DIR = ".next-e2e-production";
export const PRODUCTION_INFO_FILE = ".e2e-production-info.json";
const ORIGIN = "https://keryx.example.test";

function run(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: "inherit", env });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<void> {
  const state: { server?: ChildProcess } = {};
  const shutdown = (code: number) => {
    state.server?.kill("SIGTERM");
    rmSync(PRODUCTION_INFO_FILE, { force: true });
    process.exit(code);
  };
  process.on("SIGTERM", () => shutdown(0));
  process.on("SIGINT", () => shutdown(0));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEXT_DIST_DIR: DIST_DIR,
    APP_ENV: "production",
    APP_URL: ORIGIN,
    NEXT_PUBLIC_SITE_URL: ORIGIN,
    EMAIL_MODE: "resend",
    RESEND_API_KEY: "placeholder-not-a-real-key",
    EMAIL_FROM: "Keryx <noreply@keryx.example.test>",
    LEAD_NOTIFICATION_TO: "leads@keryx.example.test",
    ENABLE_PUBLIC_LEADS: "false",
    ENABLE_PUBLIC_INVENTORY: "false",
    NEXT_PUBLIC_CONTACT_EMAIL: "",
    NEXT_PUBLIC_WHATSAPP_NUMBER: "",
  };
  delete env.DATABASE_URL;
  const next = join("node_modules", "next", "dist", "bin", "next");
  if ((await run([next, "build"], env)) !== 0) return shutdown(1);
  writeFileSync(PRODUCTION_INFO_FILE, JSON.stringify({ distDir: DIST_DIR, port: PORT }));
  state.server = spawn(process.execPath, [next, "start", "--port", String(PORT), "--hostname", "127.0.0.1"], { stdio: "inherit", env });
  state.server.on("exit", (code) => shutdown(code ?? 0));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
