/**
 * Integration test runner. Needs a real PostgreSQL; never mocks one.
 *
 * 1. If TEST_DATABASE_URL is set (for example a CI service container), use it as is.
 *    The role needs CREATEDB: every test file creates and drops its own empty database.
 * 2. Otherwise start a throwaway embedded PostgreSQL (devDependency `embedded-postgres`,
 *    test-only, needs owner approval because it is published only with a -beta tag).
 *    PostgreSQL refuses to run as root, so when this process is root (some containers and
 *    sandboxes) it re-executes itself inside a user namespace mapped to a normal uid:
 *      unshare -U --map-user=<uid> --map-group=<gid> env HOME=<tmp> ...
 *    Override the ids with KERYX_TEST_UID / KERYX_TEST_GID if 1000/1001 do not exist.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

const WRAPPED = "KERYX_TEST_USERNS";
const vitestArgs = ["vitest", "run", "--config", "vitest.integration.config.ts", ...process.argv.slice(2)];

function runVitest(env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("pnpm", ["exec", ...vitestArgs], { stdio: "inherit", env });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function main(): Promise<number> {
  if (process.env.TEST_DATABASE_URL) {
    console.log("Using TEST_DATABASE_URL for integration tests.");
    return runVitest(process.env);
  }

  if (typeof process.getuid === "function" && process.getuid() === 0 && !process.env[WRAPPED]) {
    const uid = process.env.KERYX_TEST_UID ?? "1000";
    const gid = process.env.KERYX_TEST_GID ?? "1001";
    const home = mkdtempSync(join(tmpdir(), "keryx-home-"));
    console.log(`Running as root: re-executing in a user namespace (uid ${uid}) so PostgreSQL can start.`);
    try {
      const result = spawnSync(
        "unshare",
        ["-U", `--map-user=${uid}`, `--map-group=${gid}`, "env", `HOME=${home}`, `${WRAPPED}=1`, process.execPath, ...process.execArgv, ...process.argv.slice(1)],
        { stdio: "inherit", env: process.env },
      );
      return result.status ?? 1;
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  const dataDir = mkdtempSync(join(tmpdir(), "keryx-pg-"));
  const port = await freePort();
  const password = `t${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`; // throwaway, local only
  const pg = new EmbeddedPostgres({ databaseDir: dataDir, user: "keryx_test", password, port, persistent: false, onLog: () => undefined, onError: () => undefined });
  try {
    await pg.initialise();
    await pg.start();
    const url = `postgres://keryx_test:${password}@127.0.0.1:${port}/postgres`;
    return await runVitest({ ...process.env, TEST_DATABASE_URL: url });
  } finally {
    await pg.stop().catch(() => undefined);
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
