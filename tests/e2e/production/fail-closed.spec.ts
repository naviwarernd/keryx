import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Real behaviour of APP_ENV=production with EMAIL_MODE=log, measured against the production build:
 * the server still boots (the env contract is parsed lazily, per request, not at startup), static pages still
 * serve, and every code path that parses the environment answers 503 and logs an EnvError. Nothing is sent.
 * The rule itself is unit tested in src/lib/env.test.ts and src/lib/adapters.test.ts.
 *
 * A second server is started from the same build (scripts/e2e-production-server.ts writes the info file) with
 * only EMAIL_MODE changed to log.
 */
const PORT = Number(process.env.E2E_PRODUCTION_FAILCLOSED_PORT ?? 3104);
const BASE = `http://127.0.0.1:${PORT}`;

test.describe.configure({ mode: "serial" });

let server: ChildProcess | undefined;
let output = "";

test.beforeAll(async () => {
  const info = JSON.parse(readFileSync(".e2e-production-info.json", "utf8")) as { distDir: string };
  server = spawn(process.execPath, [join("node_modules", "next", "dist", "bin", "next"), "start", "--port", String(PORT), "--hostname", "127.0.0.1"], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: info.distDir,
      APP_ENV: "production",
      APP_URL: "https://keryx.example.test",
      NEXT_PUBLIC_SITE_URL: "https://keryx.example.test",
      EMAIL_MODE: "log",
      ENABLE_PUBLIC_LEADS: "false",
      ENABLE_PUBLIC_INVENTORY: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  server.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await fetch(`${BASE}/robots.txt`);
      return;
    } catch {
      if (Date.now() > deadline) throw new Error("fail-closed server did not start");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
});

test.afterAll(() => {
  server?.kill("SIGTERM");
});

test("production with EMAIL_MODE=log boots but fails closed on env-dependent routes", async ({ request }) => {
  // Real behaviour: no boot-time refusal, static pages still serve.
  expect((await request.get(`${BASE}/robots.txt`)).status()).toBe(200);

  // The lead API parses the environment, rejects it and answers 503 without delivering anything.
  const lead = await request.post(`${BASE}/api/v1/leads`, { data: {} });
  expect(lead.status()).toBe(503);
  expect((await lead.json()).error.code).toBe("SERVICE_UNAVAILABLE");

  await expect.poll(() => output).toContain("EnvError");
  // Messages name variables and rules, never values.
  expect(output).not.toContain("placeholder-not-a-real-key");
});
