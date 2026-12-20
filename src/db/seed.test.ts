import { describe, expect, it } from "vitest";
import { assertSeedAllowed, SeedRefusedError } from "./seed";

describe("assertSeedAllowed", () => {
  it("allows only APP_ENV=development", () => {
    expect(() => assertSeedAllowed({ APP_ENV: "development" })).not.toThrow();
  });

  it.each(["production", "preview", "test", "", "staging"])("refuses APP_ENV=%j", (value) => {
    expect(() => assertSeedAllowed({ APP_ENV: value })).toThrow(SeedRefusedError);
  });

  it("refuses when APP_ENV is unset", () => {
    expect(() => assertSeedAllowed({})).toThrow(/unset/);
  });

  it("refuses NODE_ENV=production even with APP_ENV=development", () => {
    expect(() => assertSeedAllowed({ APP_ENV: "development", NODE_ENV: "production" })).toThrow(SeedRefusedError);
  });
});
