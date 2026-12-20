/**
 * Repo-local secret scan (no dependency). Searches tracked and untracked source files for common
 * credential patterns and exits 1 on any hit. Skips build output, dependencies and lock files.
 * A line can opt out with the marker "secret-scan: allow" and a reason, for documented dummy values.
 *
 * This is a safety net, not a replacement for a hosted scanner such as GitHub secret scanning.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".next", ".pnpm-store", ".git", "test-results", "playwright-report", "blob-report", "coverage", ".vercel", ".agents"]);
const SKIP_FILES = new Set(["pnpm-lock.yaml", "scripts/scan-secrets.ts"]);
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|json|md|mdx|yml|yaml|toml|env|example|sql|css|html|txt|sh)$/i;
const ALLOW = "secret-scan: allow";

const PATTERNS: Array<[string, RegExp]> = [
  ["private key block", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ["AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["Resend API key", /\bre_[A-Za-z0-9]{20,}\b/],
  ["Google OAuth client secret", /\bGOCSPX-[A-Za-z0-9_-]{10,}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["Stripe live key", /\b[sr]k_live_[A-Za-z0-9]{16,}\b/],
  ["Vercel Blob token", /\bvercel_blob_rw_[A-Za-z0-9_]{10,}\b/],
  ["database URL with password", /\bpostgres(?:ql)?:\/\/[^\s:@/]+:[^\s@/]{3,}@(?!localhost|127\.0\.0\.1|\[::1\])[^\s/]+/i],
  ["JWT", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  [
    "secret assigned a literal value",
    /\b(?:BETTER_AUTH_SECRET|RATE_LIMIT_HMAC_SECRET|CRON_SECRET|TURNSTILE_SECRET_KEY|GOOGLE_CLIENT_SECRET|RESEND_API_KEY|BLOB_READ_WRITE_TOKEN)\s*[=:]\s*["']?(?!["']|\s|$|your-|change|example|placeholder|<|\$\{|\$|process\.env|undefined|1x0{10,}|2x0{10,}|3x0{10,})[A-Za-z0-9/+_.=-]{16,}/,
  ],
];

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry) || entry.startsWith(".next-") || entry.startsWith(".e2e-")) continue;
    const path = join(dir, entry);
    const info = statSync(path);
    if (info.isDirectory()) yield* walk(path);
    else if (info.size < 1_000_000 && (TEXT_EXT.test(entry) || entry.startsWith(".env"))) yield path;
  }
}

const hits: string[] = [];
let scanned = 0;
for (const file of walk(ROOT)) {
  const name = relative(ROOT, file);
  if (SKIP_FILES.has(name)) continue;
  scanned++;
  readFileSync(file, "utf8").split("\n").forEach((line, index) => {
    if (line.includes(ALLOW)) return;
    for (const [label, pattern] of PATTERNS) if (pattern.test(line)) hits.push(`${name}:${index + 1}  ${label}`);
  });
}

if (hits.length > 0) {
  console.error(`Possible secrets (${hits.length}). Values are not printed:\n${hits.join("\n")}`);
  process.exit(1);
}
console.log(`security:secrets OK. Scanned ${scanned} files with ${PATTERNS.length} patterns, no matches.`);
