import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { selectAntiSpamAdapter, selectEmailAdapter, TestAdapterInProductionError } from "./adapters";
import { creativeApproveRequiresDifferentStaff, EnvError, getAppEnv, isPilotPortalEnabled, parseEnv, paymentVerifyRequiresDifferentStaff } from "./env";
import { getPublicEnv } from "./public-env";

const secret = (c: string) => c.repeat(40);
const TEST_SECRET = "1x0000000000000000000000000000000AA";
const TEST_SITE = "1x00000000000000000000AA";

const productionBase = {
  APP_ENV: "production",
  APP_URL: "https://example.test",
  NEXT_PUBLIC_SITE_URL: "https://example.test",
  EMAIL_MODE: "resend",
};

const emailReady = { RESEND_API_KEY: "key", EMAIL_FROM: "a@example.test", LEAD_NOTIFICATION_TO: "b@example.test" };

const leadsReady = {
  ENABLE_PUBLIC_LEADS: "true",
  DATABASE_URL: "postgres://user:pass@db.example.test/app", // secret-scan: allow synthetic fixture
  TURNSTILE_SECRET_KEY: "live-secret",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "live-site",
  RATE_LIMIT_HMAC_SECRET: secret("r"),
  BETTER_AUTH_SECRET: secret("b"),
  RESEND_API_KEY: "key",
  EMAIL_FROM: "a@example.test",
  LEAD_NOTIFICATION_TO: "b@example.test",
  EMAIL_MODE: "resend",
};

describe("env defaults fail closed", () => {
  it("parses an empty environment without secrets", () => {
    const env = parseEnv({});
    expect(env.APP_ENV).toBe("development");
    expect(env.ENABLE_PUBLIC_LEADS).toBe(false);
    expect(env.ENABLE_PUBLIC_INVENTORY).toBe(false);
    expect(env.ENABLE_PILOT_PORTAL).toBe(false);
    expect(env.EMAIL_MODE).toBe("log");
  });

  it("treats blank values from .env.example as unset", () => {
    expect(parseEnv({ DATABASE_URL: "", RESEND_API_KEY: "", ENABLE_PUBLIC_LEADS: "" }).ENABLE_PUBLIC_LEADS).toBe(false);
  });

  it.each(["TRUE", "True", "1", "yes", "on", " true", "false", ""])("flag value %j is not enabled", (value) => {
    expect(parseEnv({ ENABLE_PUBLIC_INVENTORY: value, DATABASE_URL: "x" }).ENABLE_PUBLIC_INVENTORY).toBe(false);
  });

  it("enables a flag only for the literal true", () => {
    expect(parseEnv({ ENABLE_PUBLIC_INVENTORY: "true", DATABASE_URL: "x" }).ENABLE_PUBLIC_INVENTORY).toBe(true);
  });

  it("rejects an unknown APP_ENV", () => {
    expect(() => parseEnv({ APP_ENV: "staging" })).toThrow(EnvError);
    expect(() => {
      const previous = process.env.APP_ENV;
      process.env.APP_ENV = "staging";
      try {
        getAppEnv();
      } finally {
        if (previous === undefined) delete process.env.APP_ENV;
        else process.env.APP_ENV = previous;
      }
    }).toThrow(EnvError);
  });

  it("allows the pilot portal flag outside production only", () => {
    for (const APP_ENV of ["development", "test", "preview"]) {
      expect(parseEnv({ APP_ENV, ENABLE_PILOT_PORTAL: "true", RATE_LIMIT_HMAC_SECRET: "r".repeat(40) }).ENABLE_PILOT_PORTAL).toBe(true);
    }
    expect(parseEnv({ ENABLE_PILOT_PORTAL: "true" }).ENABLE_PILOT_PORTAL).toBe(true);
    expect(() => parseEnv({ ...productionBase, ...emailReady, ENABLE_PILOT_PORTAL: "true" })).toThrow(/ENABLE_PILOT_PORTAL.*B12/);
  });

  it("a preview with the portal on requires the rate limit secret, which must differ from the auth secret", () => {
    expect(() => parseEnv({ APP_ENV: "preview", ENABLE_PILOT_PORTAL: "true" })).toThrow(/RATE_LIMIT_HMAC_SECRET.*required/);
    expect(() => parseEnv({ APP_ENV: "preview", ENABLE_PILOT_PORTAL: "true", BETTER_AUTH_SECRET: "s".repeat(40), RATE_LIMIT_HMAC_SECRET: "s".repeat(40) })).toThrow(/must differ/);
    // Flag off: nothing is required. Development and test keep working without the secret (limits are skipped there by design).
    expect(parseEnv({ APP_ENV: "preview" }).ENABLE_PILOT_PORTAL).toBe(false);
    expect(parseEnv({ APP_ENV: "development", ENABLE_PILOT_PORTAL: "true" }).ENABLE_PILOT_PORTAL).toBe(true);
  });

  it("isPilotPortalEnabled fails closed", () => {
    expect(isPilotPortalEnabled({})).toBe(false);
    expect(isPilotPortalEnabled({ ENABLE_PILOT_PORTAL: "TRUE" })).toBe(false);
    expect(isPilotPortalEnabled({ ENABLE_PILOT_PORTAL: "true", APP_ENV: "production" })).toBe(false);
    expect(isPilotPortalEnabled({ ENABLE_PILOT_PORTAL: "true", APP_ENV: "staging" })).toBe(false);
    for (const APP_ENV of ["development", "test", "preview"]) expect(isPilotPortalEnabled({ ENABLE_PILOT_PORTAL: "true", APP_ENV })).toBe(true);
    expect(isPilotPortalEnabled({ ENABLE_PILOT_PORTAL: "true" })).toBe(true);
  });
});

describe("production rules", () => {
  it("accepts a complete production configuration", () => {
    expect(parseEnv({ ...productionBase, ...emailReady }).APP_ENV).toBe("production");
  });

  it("fails closed when resend mode lacks its settings in production", () => {
    expect(() => parseEnv(productionBase)).toThrow(/RESEND_API_KEY.*EMAIL_FROM.*LEAD_NOTIFICATION_TO/s);
    expect(() => parseEnv({ ...productionBase, ...emailReady, EMAIL_FROM: "" })).toThrow(/EMAIL_FROM/);
  });

  it("rejects log email mode", () => {
    expect(() => parseEnv({ ...productionBase, EMAIL_MODE: "log" })).toThrow(/EMAIL_MODE/);
    expect(() => parseEnv({ APP_ENV: "production", APP_URL: "https://a.test", NEXT_PUBLIC_SITE_URL: "https://a.test" })).toThrow(/EMAIL_MODE/);
  });

  it("rejects non-https origins", () => {
    expect(() => parseEnv({ ...productionBase, APP_URL: "http://example.test" })).toThrow(/APP_URL/);
    expect(() => parseEnv({ ...productionBase, NEXT_PUBLIC_SITE_URL: "http://example.test" })).toThrow(/NEXT_PUBLIC_SITE_URL/);
  });

  it("rejects Turnstile test keys", () => {
    expect(() => parseEnv({ ...productionBase, TURNSTILE_SECRET_KEY: TEST_SECRET })).toThrow(/Turnstile test keys/);
    expect(() => parseEnv({ ...productionBase, NEXT_PUBLIC_TURNSTILE_SITE_KEY: TEST_SITE })).toThrow(/Turnstile test keys/);
  });

  it("allows log email and Turnstile test keys outside production", () => {
    const env = parseEnv({ APP_ENV: "preview", EMAIL_MODE: "log", TURNSTILE_SECRET_KEY: TEST_SECRET });
    expect(selectEmailAdapter(env)).toBe("log");
    expect(selectAntiSpamAdapter(env)).toBe("test");
  });
});

describe("preview environment", () => {
  const previewBase = { APP_ENV: "preview", APP_URL: "https://preview.example.test", NEXT_PUBLIC_SITE_URL: "https://preview.example.test" };

  it("allows log email, Turnstile test keys and http origins", () => {
    const env = parseEnv({ APP_ENV: "preview", APP_URL: "http://preview.example.test", TURNSTILE_SECRET_KEY: TEST_SECRET, NEXT_PUBLIC_TURNSTILE_SITE_KEY: TEST_SITE });
    expect(selectEmailAdapter(env)).toBe("log");
    expect(selectAntiSpamAdapter(env)).toBe("test");
  });

  it("rejects live email delivery in preview", () => {
    expect(() => parseEnv({ ...previewBase, EMAIL_MODE: "resend", ...emailReady })).toThrow(/EMAIL_MODE/);
  });

  it("allows public leads in preview with log email and Turnstile test keys", () => {
    const env = parseEnv({ ...previewBase, ...leadsReady, EMAIL_MODE: "log", TURNSTILE_SECRET_KEY: TEST_SECRET, NEXT_PUBLIC_TURNSTILE_SITE_KEY: TEST_SITE });
    expect(env.ENABLE_PUBLIC_LEADS).toBe(true);
  });

  it("allows public leads in preview with non-test Turnstile keys and log email", () => {
    expect(parseEnv({ ...previewBase, ...leadsReady, EMAIL_MODE: "log" }).ENABLE_PUBLIC_LEADS).toBe(true);
  });

  it("defaults the pilot portal off and allows it when explicitly enabled", () => {
    expect(parseEnv({ ...previewBase, ENABLE_PILOT_PORTAL: "true", RATE_LIMIT_HMAC_SECRET: "r".repeat(40) }).ENABLE_PILOT_PORTAL).toBe(true);
    expect(parseEnv(previewBase).ENABLE_PILOT_PORTAL).toBe(false);
  });

  it("production still rejects log mode, test Turnstile keys and http origins", () => {
    expect(() => parseEnv({ ...productionBase, EMAIL_MODE: "log" })).toThrow(/log mode/);
    expect(() => parseEnv({ ...productionBase, ...emailReady, TURNSTILE_SECRET_KEY: TEST_SECRET })).toThrow(/Turnstile test keys/);
    expect(() => parseEnv({ ...productionBase, ...emailReady, APP_URL: "http://example.test" })).toThrow(/APP_URL/);
  });
});

describe("adapter guard", () => {
  it("throws for test adapters when APP_ENV=production", () => {
    expect(() => selectEmailAdapter({ APP_ENV: "production", EMAIL_MODE: "log", TURNSTILE_SECRET_KEY: undefined })).toThrow(
      TestAdapterInProductionError,
    );
    expect(() =>
      selectAntiSpamAdapter({ APP_ENV: "production", EMAIL_MODE: "resend", TURNSTILE_SECRET_KEY: TEST_SECRET }),
    ).toThrow(TestAdapterInProductionError);
  });

  it("selects live adapters in production", () => {
    const env = { APP_ENV: "production", EMAIL_MODE: "resend", TURNSTILE_SECRET_KEY: "live-secret" } as const;
    expect(selectEmailAdapter(env)).toBe("resend");
    expect(selectAntiSpamAdapter(env)).toBe("turnstile");
  });
});

describe("public leads flag", () => {
  it("passes when everything required is present", () => {
    expect(parseEnv(leadsReady).ENABLE_PUBLIC_LEADS).toBe(true);
  });

  it("requires database, Turnstile and rate limit secrets", () => {
    const message = (() => {
      try {
        parseEnv({ ENABLE_PUBLIC_LEADS: "true" });
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    })();
    for (const name of ["DATABASE_URL", "TURNSTILE_SECRET_KEY", "NEXT_PUBLIC_TURNSTILE_SITE_KEY", "RATE_LIMIT_HMAC_SECRET"]) {
      expect(message).toContain(name);
    }
  });

  it("requires a rate limit secret distinct from the auth secret", () => {
    expect(() => parseEnv({ ...leadsReady, RATE_LIMIT_HMAC_SECRET: leadsReady.BETTER_AUTH_SECRET })).toThrow(/must differ/); // secret-scan: allow synthetic fixture
  });

  it("requires provider settings in resend mode", () => {
    expect(() => parseEnv({ ...leadsReady, RESEND_API_KEY: "" })).toThrow(/RESEND_API_KEY/);
  });

  it("does not leak secret values in error messages", () => {
    try {
      parseEnv({ ...leadsReady, RATE_LIMIT_HMAC_SECRET: leadsReady.BETTER_AUTH_SECRET, EMAIL_FROM: "" }); // secret-scan: allow synthetic fixture
    } catch (error) {
      expect((error as Error).message).not.toContain(leadsReady.BETTER_AUTH_SECRET);
    }
  });
});

describe("public env", () => {
  it("works with no environment set", () => {
    expect(getPublicEnv().NEXT_PUBLIC_SITE_URL).toBe("http://localhost:3000");
  });

  it("exposes only NEXT_PUBLIC_ names and never mentions server secrets", () => {
    expect(Object.keys(getPublicEnv()).every((key) => key.startsWith("NEXT_PUBLIC_"))).toBe(true);
    const source = readFileSync(new URL("./public-env.ts", import.meta.url), "utf8");
    const serverNames = [
      "DATABASE_URL",
      "DATABASE_MIGRATION_URL",
      "BETTER_AUTH_SECRET",
      "GOOGLE_CLIENT_SECRET",
      "RESEND_API_KEY",
      "TURNSTILE_SECRET_KEY",
      "RATE_LIMIT_HMAC_SECRET",
      "CRON_SECRET",
      "BLOB_READ_WRITE_TOKEN",
    ];
    for (const name of serverNames) expect(source).not.toContain(name);
    expect(source).not.toMatch(/import\s+["']server-only["']/);
  });
});

describe("strict maker-checker flags (ADR 0014)", () => {
  it("default to false and are true only for the literal string true", () => {
    const env = parseEnv({});
    expect(env.PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF).toBe(false);
    expect(env.CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF).toBe(false);
    expect(paymentVerifyRequiresDifferentStaff({})).toBe(false);
    expect(creativeApproveRequiresDifferentStaff({})).toBe(false);
    for (const value of ["TRUE", "1", "yes", "", "false"]) {
      expect(paymentVerifyRequiresDifferentStaff({ PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF: value })).toBe(false);
      expect(creativeApproveRequiresDifferentStaff({ CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF: value })).toBe(false);
    }
    expect(paymentVerifyRequiresDifferentStaff({ PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF: "true" })).toBe(true);
    expect(creativeApproveRequiresDifferentStaff({ CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF: "true" })).toBe(true);
  });

  it("are accepted in every APP_ENV, including production", () => {
    const strict = { PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF: "true", CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF: "true" };
    expect(parseEnv({ ...productionBase, ...emailReady, ...strict }).PAYMENT_VERIFY_REQUIRES_DIFFERENT_STAFF).toBe(true);
    expect(parseEnv({ APP_ENV: "preview", ...strict }).CREATIVE_APPROVE_REQUIRES_DIFFERENT_STAFF).toBe(true);
  });
});
