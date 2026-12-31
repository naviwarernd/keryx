/**
 * Starts the leads-enabled app for Playwright (see playwright.config.ts).
 *
 * 1. Disposable PostgreSQL: a fresh database on TEST_DATABASE_URL when set, otherwise a throwaway
 *    embedded PostgreSQL (same root handling as tests/integration/run.ts).
 * 2. Applies the committed migrations.
 * 3. Builds a separate copy of the app (NEXT_PUBLIC_* values are inlined at build time, so the
 *    flags-off build in .next cannot be reused) and serves it on E2E_LEADS_PORT.
 * 4. Writes the database URL to .e2e-leads-db.json so specs can verify rows. The file is gitignored.
 *
 * Test-only values: Cloudflare dummy Turnstile keys, EMAIL_MODE=log, APP_ENV=test. Nothing real is used.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { runMigrations } from "../src/db/migrate";

const WRAPPED = "KERYX_E2E_USERNS";
const PORT = Number(process.env.E2E_LEADS_PORT ?? 3101);
// scripts/e2e-catalog-server.ts reuses this file with its own port, build folder, info file and inventory flag.
const DIST_DIR = process.env.E2E_DIST_DIR ?? ".next-e2e-leads";
const DB_INFO_FILE = process.env.E2E_DB_INFO_FILE ?? ".e2e-leads-db.json";
const INVENTORY = process.env.E2E_ENABLE_INVENTORY === "true" ? "true" : "false";
// A tiny synthetic image so publication can verify a photo file. Gitignored, removed on shutdown.
const FIXTURE_PHOTO = join("public", "placements", "e2e-fixture.png");
const FIXTURE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

function run(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: "inherit", env });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<void> {
  const cleanups: Array<() => Promise<void> | void> = [];
  const state: { server?: ChildProcess } = {};
  const shutdown = async (code: number) => {
    state.server?.kill("SIGTERM");
    for (const cleanup of cleanups.reverse()) await Promise.resolve(cleanup()).catch(() => undefined);
    rmSync(DB_INFO_FILE, { force: true });
    rmSync(FIXTURE_PHOTO, { force: true });
    process.exit(code);
  };
  process.on("SIGTERM", () => void shutdown(0));
  process.on("SIGINT", () => void shutdown(0));

  let databaseUrl: string;
  try {
    if (process.env.TEST_DATABASE_URL) {
      const name = `keryx_e2e_${randomBytes(6).toString("hex")}`;
      const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
      await admin.query(`CREATE DATABASE ${name}`);
      await admin.end();
      databaseUrl = withDatabase(process.env.TEST_DATABASE_URL, name);
      cleanups.push(async () => {
        const cleanup = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 1 });
        await cleanup.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await cleanup.end();
      });
    } else {
      const dataDir = mkdtempSync(join(tmpdir(), "keryx-e2e-pg-"));
      const port = await freePort();
      const password = `t${randomBytes(8).toString("hex")}`; // throwaway, local only
      const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: "keryx_e2e", password, port, persistent: false, onLog: () => undefined, onError: () => undefined });
      await pg.initialise();
      await pg.start();
      cleanups.push(async () => {
        await pg.stop();
        rmSync(dataDir, { recursive: true, force: true });
      });
      databaseUrl = `postgres://keryx_e2e:${password}@127.0.0.1:${port}/postgres`;
    }
    await runMigrations(databaseUrl);
  } catch (error) {
    console.error(`E2E database setup failed: ${error instanceof Error ? error.message : "unknown error"}`);
    return void (await shutdown(1));
  }

  const origin = `http://127.0.0.1:${PORT}`;
  const authSecret = randomBytes(32).toString("hex");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEXT_DIST_DIR: DIST_DIR,
    APP_ENV: "test",
    APP_URL: origin,
    NEXT_PUBLIC_SITE_URL: origin,
    DATABASE_URL: databaseUrl,
    ENABLE_PUBLIC_LEADS: "true",
    ENABLE_PUBLIC_INVENTORY: INVENTORY,
    // Allowed because APP_ENV=test. Exercises the Release B2 portal (organizations, invitations, /portal).
    ENABLE_PILOT_PORTAL: "true",
    // Release B6: in-memory private store and test scanner, allowed only because APP_ENV=test. No network, no Vercel Blob.
    CREATIVE_STORAGE_MODE: "test",
    EMAIL_MODE: "log",
    // Cloudflare documented dummy keys: always-pass secret, test site key. Offline adapter only.
    TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
    RATE_LIMIT_HMAC_SECRET: randomBytes(32).toString("hex"),
    NEXT_PUBLIC_CONTACT_EMAIL: "",
    NEXT_PUBLIC_WHATSAPP_NUMBER: "",
    // Throwaway, local only. No Google client: sign-in is never attempted, specs seed sessions instead.
    BETTER_AUTH_SECRET: authSecret,
  };
  mkdirSync(join("public", "placements"), { recursive: true });
  writeFileSync(FIXTURE_PHOTO, Buffer.from(FIXTURE_PNG, "base64"));
  const next = join("node_modules", "next", "dist", "bin", "next");
  if ((await run([next, "build"], env)) !== 0) return void (await shutdown(1));
  writeFileSync(DB_INFO_FILE, JSON.stringify({ databaseUrl, origin, authSecret }));
  state.server = spawn(process.execPath, [next, "start", "--port", String(PORT), "--hostname", "127.0.0.1"], { stdio: "inherit", env });
  state.server.on("exit", (code) => void shutdown(code ?? 0));
}

function reexecAsNormalUser(): Promise<number> {
  const uid = process.env.KERYX_TEST_UID ?? "1000";
  const gid = process.env.KERYX_TEST_GID ?? "1001";
  const home = mkdtempSync(join(tmpdir(), "keryx-e2e-home-"));
  return new Promise((resolve) => {
    const child = spawn(
      "unshare",
      ["-U", `--map-user=${uid}`, `--map-group=${gid}`, "env", `HOME=${home}`, `${WRAPPED}=1`, process.execPath, ...process.execArgv, ...process.argv.slice(1)],
      { stdio: "inherit", env: process.env },
    );
    const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
    process.on("SIGTERM", forward("SIGTERM"));
    process.on("SIGINT", forward("SIGINT"));
    child.on("exit", (code) => {
      rmSync(home, { recursive: true, force: true });
      resolve(code ?? 1);
    });
  });
}

if (typeof process.getuid === "function" && process.getuid() === 0 && !process.env[WRAPPED] && !process.env.TEST_DATABASE_URL) {
  reexecAsNormalUser().then((code) => process.exit(code));
} else {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
