import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENV_KEYS } from "./env";

/** Documented variables that are intentionally not part of the env.ts contract. */
const NON_CONTRACT_KEYS = [
  "TEST_DATABASE_URL", // integration tests only
  "SEED_CONFIRM_SYNTHETIC", // read by scripts/seed-preview.ts only
  "SEED_DATABASE_LABEL", // read by scripts/seed-preview.ts only
];

/** Keys assigned on a line, including commented-out `# KEY=value` lines. */
function keysIn(file: string): string[] {
  const keys = new Set<string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*#?\s*([A-Z][A-Z0-9_]*)=/.exec(line);
    if (match) keys.add(match[1]!);
  }
  return [...keys];
}

describe(".env example files match the env.ts contract", () => {
  it("lists every env.ts key in .env.example, and nothing else except documented non-contract keys", () => {
    const documented = keysIn(".env.example");
    expect(ENV_KEYS.filter((key) => !documented.includes(key))).toEqual([]);
    expect(documented.filter((key) => !ENV_KEYS.includes(key) && !NON_CONTRACT_KEYS.includes(key))).toEqual([]);
  });

  it.each([".env.preview.example", ".env.production.example"])("%s uses only known keys and no values", (file) => {
    const keys = keysIn(file);
    expect(keys.filter((key) => !ENV_KEYS.includes(key) && !NON_CONTRACT_KEYS.includes(key))).toEqual([]);
    // Secrets and URLs stay blank placeholders.
    const text = readFileSync(file, "utf8");
    for (const name of ["DATABASE_URL", "DATABASE_MIGRATION_URL", "BETTER_AUTH_SECRET", "RATE_LIMIT_HMAC_SECRET", "RESEND_API_KEY", "TURNSTILE_SECRET_KEY", "CRON_SECRET", "GOOGLE_CLIENT_SECRET"]) {
      expect(text).toMatch(new RegExp(`^${name}=$`, "m"));
    }
  });

  it("sets the right APP_ENV and safe defaults in the environment templates", () => {
    const preview = readFileSync(".env.preview.example", "utf8");
    const production = readFileSync(".env.production.example", "utf8");
    expect(preview).toMatch(/^APP_ENV=preview$/m);
    expect(preview).toMatch(/^EMAIL_MODE=log$/m);
    expect(production).toMatch(/^APP_ENV=production$/m);
    expect(production).toMatch(/^EMAIL_MODE=resend$/m);
    for (const text of [preview, production]) {
      expect(text).toMatch(/^ENABLE_PUBLIC_LEADS=false$/m);
      expect(text).toMatch(/^ENABLE_PILOT_PORTAL=false$/m);
    }
    // Strict maker-checker: off in the lenient templates, recommended on in production (ADR 0014).
    expect(preview).toMatch(/^PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF=false$/m);
    expect(production).toMatch(/^PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF=true$/m);
    expect(production).toMatch(/^CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF=true$/m);
    expect(readFileSync(".env.example", "utf8")).toMatch(/^PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF=false$/m);
  });
});
