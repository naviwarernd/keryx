import { describe, expect, it } from "vitest";
import type { Database } from "@/db/client";
import { buildHealthPayload, pingDatabase } from "./health";

const fakeDb = (execute: () => Promise<unknown>) => (() => ({ execute }) as unknown as Database);

describe("pingDatabase", () => {
  it("is true when the query succeeds", async () => {
    expect(await pingDatabase(fakeDb(async () => [{}]))).toBe(true);
  });
  it("is false when the query rejects, or the database cannot be created", async () => {
    expect(await pingDatabase(fakeDb(async () => Promise.reject(new Error("secret detail"))))).toBe(false);
    expect(
      await pingDatabase(() => {
        throw new Error("DATABASE_URL is required");
      }),
    ).toBe(false);
  });
  it("is false when the query exceeds the timeout", async () => {
    expect(await pingDatabase(fakeDb(() => new Promise(() => undefined)), 20)).toBe(false);
  });
});

describe("buildHealthPayload", () => {
  it("has exactly the minimal shape", () => {
    expect(buildHealthPayload({ version: "1.2.3", appEnv: "preview", db: true })).toEqual({ status: "ok", version: "1.2.3", appEnv: "preview", db: true });
    expect(buildHealthPayload({ version: "1.2.3", appEnv: "preview", db: false }).status).toBe("degraded");
  });
});
