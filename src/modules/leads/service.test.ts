import { describe, expect, it } from "vitest";
import { parseEnv, type Env } from "@/lib/env";
import { canonicalJson, createLead, isHoneypotHit, generateReference, isTrustedOrigin, payloadDigest, readBodyLimited, type LeadDeps } from "./service";
import { parseLeadPayload } from "./schema";
import { MAX_BODY_BYTES } from "./types";

const SECRET = "r".repeat(40);
export const baseEnv = {
  APP_ENV: "development",
  APP_URL: "https://keryx.example",
  NEXT_PUBLIC_SITE_URL: "https://keryx.example",
  DATABASE_URL: "postgres://unused",
  ENABLE_PUBLIC_LEADS: "true",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  RATE_LIMIT_HMAC_SECRET: SECRET,
};
const env = (over: Record<string, string> = {}): Env => parseEnv({ ...baseEnv, ...over });

const payload = {
  type: "ADVERTISER",
  name: "Test Applicant",
  organization: "Example Test Brand",
  email: "test@example.test",
  interest: "SCREEN",
  area: "Adenta",
  privacyAcknowledged: true,
  privacyVersion: "v1",
  captchaToken: "TEST_ONLY",
};
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://keryx.example/api/v1/leads", {
    method: "POST",
    body,
    headers: { origin: "https://keryx.example", "content-type": "application/json", "idempotency-key": "key-12345678", ...headers },
  });
// The early gates (flag, origin, size, JSON) must answer before any database access.
const noDb: LeadDeps = { env: () => env(), db: () => ({}) as never, requestId: () => "req_test", logSink: () => undefined };

describe("early gates", () => {
  it("503 when the flag is anything but true", async () => {
    for (const value of ["false", "TRUE", "1", ""]) {
      const res = await createLead(post(JSON.stringify(payload)), { ...noDb, env: () => env({ ENABLE_PUBLIC_LEADS: value }) });
      expect(res.status).toBe(503);
    }
  });
  it("503 when the environment is invalid or the database is unavailable", async () => {
    const throwing = () => {
      throw new Error("no env");
    };
    expect((await createLead(post("{}"), { ...noDb, env: throwing })).status).toBe(503);
    expect((await createLead(post("{}"), { ...noDb, db: throwing })).status).toBe(503);
  });
  it("403 for a missing, null or foreign origin", async () => {
    for (const origin of [undefined, "null", "https://evil.example", "https://keryx.example.evil.test", "http://keryx.example"]) {
      const headers: Record<string, string> = origin ? { origin } : {};
      const req = new Request("https://keryx.example/api/v1/leads", { method: "POST", body: "{}", headers: { "idempotency-key": "key-12345678", ...headers } });
      const res = await createLead(req, noDb);
      expect(res.status, String(origin)).toBe(403);
    }
  });
  it("413 above the body cap, by header and by streamed length", async () => {
    const big = "x".repeat(MAX_BODY_BYTES + 1);
    expect((await createLead(post(big), noDb)).status).toBe(413);
    const streamed = new Request("https://keryx.example/api/v1/leads", {
      method: "POST",
      headers: { origin: "https://keryx.example" },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(big));
          c.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
    expect((await createLead(streamed, noDb)).status).toBe(413);
  });
  it("accepts a body of exactly the cap", async () => {
    const text = await readBodyLimited(post("x".repeat(MAX_BODY_BYTES)), MAX_BODY_BYTES);
    expect(text).toHaveLength(MAX_BODY_BYTES);
  });
  it("400 for malformed JSON", async () => {
    const res = await createLead(post("{not json"), noDb);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: "MALFORMED_JSON" }, requestId: "req_test" });
  });
});

describe("helpers", () => {
  it("checks origins against configuration only", () => {
    const e = env();
    expect(isTrustedOrigin("https://keryx.example", e)).toBe(true);
    expect(isTrustedOrigin("https://keryx.example/path", e)).toBe(true);
    expect(isTrustedOrigin("https://other.example", e)).toBe(false);
    expect(isTrustedOrigin(null, e)).toBe(false);
    expect(isTrustedOrigin("not a url", e)).toBe(false);
  });
  it("canonical JSON ignores key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } })).toBe(canonicalJson({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 }));
  });
  it("digest excludes captcha token and honeypot and is sensitive to content", () => {
    const parse = (extra: object) => {
      const r = parseLeadPayload({ ...payload, ...extra });
      if (!r.ok) throw new Error("invalid");
      return r.data;
    };
    const a = payloadDigest(parse({}), SECRET);
    expect(payloadDigest(parse({ captchaToken: "OTHER", honeypot: "" }), SECRET)).toBe(a);
    expect(payloadDigest(parse({ name: "Someone Else" }), SECRET)).not.toBe(a);
    expect(payloadDigest(parse({ email: "TEST@example.test" }), SECRET)).toBe(a);
    expect(payloadDigest(parse({}), "s".repeat(40))).not.toBe(a);
    expect(a).not.toContain("test");
  });
  it("generates references that match the database format", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const ref = generateReference();
      expect(ref).toMatch(/^KX-[A-Z0-9]{8}$/);
      seen.add(ref);
    }
    expect(seen.size).toBe(200);
  });
});

describe("honeypot", () => {
  it("keeps odd values through parsing and flags them as spam", () => {
    for (const honeypot of [42, { a: 1 }, ["x"], true, "x".repeat(501), "bot"]) {
      const r = parseLeadPayload({ ...payload, honeypot });
      expect(r.ok).toBe(true);
      if (r.ok) expect(isHoneypotHit(r.data.honeypot)).toBe(true);
    }
  });
  it("allows absent, null and empty values", () => {
    for (const honeypot of [undefined, null, ""]) expect(isHoneypotHit(honeypot)).toBe(false);
  });
});
