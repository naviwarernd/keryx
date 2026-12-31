/**
 * Repeated-run stability check for the real-Postgres integration tests (B11).
 *
 *   pnpm test:stability -- --runs 5 --files tests/integration/concurrency-scale.test.ts [--scale 2] [--out .work/stability.json]
 *
 * Runs `pnpm test:integration <files>` --runs times (each run starts its own throwaway PostgreSQL, see tests/integration/run.ts) and reports,
 * truthfully, how many runs passed, which tests failed and how often. A test that failed in some runs and passed in others is a flake;
 * a test that failed in every run is a failure. Exit code 0 only when every run passed.
 * Nothing is retried or hidden: a flaky run is counted as a failed run.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Args = { runs: number; scale: number; files: string[]; out: string | null };

function parseArgs(argv: string[]): Args {
  const args: Args = { runs: 5, scale: 1, files: [], out: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--runs") args.runs = Number(argv[++i]);
    else if (arg === "--scale") args.scale = Number(argv[++i]);
    else if (arg === "--out") args.out = argv[++i] ?? null;
    else if (arg === "--files") while (argv[i + 1] && !argv[i + 1]!.startsWith("--")) args.files.push(argv[++i]!);
    else throw new Error(`Unknown argument ${arg}`);
  }
  if (!Number.isInteger(args.runs) || args.runs < 1 || args.runs > 100) throw new Error("--runs must be an integer from 1 to 100");
  if (!Number.isInteger(args.scale) || args.scale < 1 || args.scale > 10) throw new Error("--scale must be an integer from 1 to 10");
  return args;
}

type VitestJson = { numPassedTests: number; numFailedTests: number; testResults: Array<{ name: string; assertionResults: Array<{ fullName: string; status: string }> }> };

function main(): number {
  const args = parseArgs(process.argv.slice(2));
  const work = mkdtempSync(join(tmpdir(), "keryx-stability-"));
  const runs: Array<{ run: number; exitCode: number; passed: number; failed: number; failedTests: string[]; seconds: number }> = [];
  try {
    for (let run = 1; run <= args.runs; run++) {
      const report = join(work, `run-${run}.json`);
      const started = Date.now();
      const result = spawnSync("pnpm", ["test:integration", ...args.files, "--reporter=json", `--outputFile=${report}`], {
        stdio: ["ignore", "ignore", "inherit"],
        env: { ...process.env, KERYX_CONCURRENCY_SCALE: String(args.scale) },
      });
      let summary: VitestJson | null = null;
      try {
        summary = JSON.parse(readFileSync(report, "utf8")) as VitestJson;
      } catch {
        summary = null;
      }
      const failedTests = summary ? summary.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status === "failed").map((a) => `${f.name.split("/tests/")[1] ?? f.name} > ${a.fullName}`)) : ["(no report: the run crashed before vitest finished)"];
      runs.push({ run, exitCode: result.status ?? 1, passed: summary?.numPassedTests ?? 0, failed: summary?.numFailedTests ?? 0, failedTests, seconds: Math.round((Date.now() - started) / 1000) });
      console.error(`run ${run}/${args.runs}: exit ${result.status}, ${summary?.numPassedTests ?? "?"} passed, ${summary?.numFailedTests ?? "?"} failed (${runs.at(-1)!.seconds}s)`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const failureCounts = new Map<string, number>();
  for (const r of runs) for (const t of r.failedTests) failureCounts.set(t, (failureCounts.get(t) ?? 0) + 1);
  const cleanRuns = runs.filter((r) => r.exitCode === 0).length;
  const report = {
    date: new Date().toISOString(),
    node: process.version,
    runs: args.runs,
    scale: args.scale,
    files: args.files.length ? args.files : "all integration files",
    cleanRuns,
    failedRuns: args.runs - cleanRuns,
    flakyTests: [...failureCounts.entries()].filter(([, n]) => n < args.runs).map(([test, failures]) => ({ test, failures, of: args.runs })),
    alwaysFailingTests: [...failureCounts.entries()].filter(([, n]) => n === args.runs).map(([test]) => test),
    perRun: runs,
  };
  const text = JSON.stringify(report, null, 2);
  if (args.out) writeFileSync(args.out, `${text}\n`);
  console.log(text);
  return cleanRuns === args.runs ? 0 : 1;
}

process.exit(main());
