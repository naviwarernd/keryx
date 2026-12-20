import { describe, expect, it } from "vitest";
import {
  buildPayload,
  clearIdempotencyKey,
  emptyValues,
  extractUtm,
  mapResponse,
  needsFreshCaptcha,
  orderErrors,
  payloadFingerprint,
  resolveIdempotencyKey,
  resolvePreselection,
  retryAfterText,
  retiresKey,
  validatePayload,
  type KeyStorage,
} from "./form";

function memoryStorage(): KeyStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const advertiserValues = () => ({
  ...emptyValues("ADVERTISER"),
  name: "Ama Test",
  organization: "Synthetic Co",
  email: "ama@example.test",
  interest: "WALL",
  area: "Osu",
  privacyAcknowledged: true,
});

describe("buildPayload and validatePayload", () => {
  it("omits blanks, keeps booleans and only persisted UTM keys", () => {
    const payload = buildPayload("ADVERTISER", advertiserValues(), {
      captchaToken: "tok",
      utm: { source: "news", term: "x", content: "y" },
    });
    expect(payload).toMatchObject({ type: "ADVERTISER", name: "Ama Test", privacyAcknowledged: true, marketingOptIn: false, privacyVersion: "v1", utm: { source: "news" } });
    expect(payload).not.toHaveProperty("phone");
    expect(payload).not.toHaveProperty("honeypot");
    expect(JSON.stringify(payload)).not.toContain('"term"');
    expect(validatePayload(payload)).toEqual({});
  });

  it("includes the honeypot only when filled", () => {
    expect(buildPayload("HOST", { ...emptyValues("HOST"), honeypot: "bot" }, {})).toHaveProperty("honeypot", "bot");
  });

  it("reports the shared schema errors for an empty advertiser form", () => {
    const errors = validatePayload(buildPayload("ADVERTISER", emptyValues("ADVERTISER"), {}));
    expect(Object.keys(errors)).toEqual(expect.arrayContaining(["name", "organization", "email", "interest", "area", "privacyAcknowledged", "captchaToken"]));
  });

  it("applies the conditional rules: channel needs contact, dates are paired", () => {
    const base = { ...advertiserValues(), channel: "PHONE", preferredStart: "2030-01-10" };
    const errors = validatePayload(buildPayload("ADVERTISER", base, { captchaToken: "t" }));
    expect(errors.channel).toMatch(/phone number/);
    expect(errors.preferredEndExclusive).toMatch(/both dates/);
  });

  it("requires host type, venue category and area for partners", () => {
    const errors = validatePayload(buildPayload("HOST", { ...emptyValues("HOST"), name: "Kojo Test", organization: "Venue", email: "k@example.test", privacyAcknowledged: true }, { captchaToken: "t" }));
    expect(Object.keys(errors).sort()).toEqual(["area", "hostType", "venueCategory"]);
  });
});

describe("orderErrors", () => {
  it("orders by form position with unknown keys last", () => {
    const ordered = orderErrors("ADVERTISER", { captchaToken: "c", zzz: "z", name: "n", area: "a" });
    expect(ordered.map((e) => e.name)).toEqual(["name", "area", "captchaToken", "zzz"]);
  });
});

describe("extractUtm", () => {
  it("keeps only known keys with safe values", () => {
    const params = new URLSearchParams({
      utm_source: "newsletter",
      utm_medium: "email",
      utm_campaign: "spring 26",
      utm_term: "a@b.com",
      utm_content: "x".repeat(101),
      ref: "https://example.test/?q=1",
      other: "x",
    });
    expect(extractUtm(params)).toEqual({ source: "newsletter", medium: "email", campaign: "spring 26" });
  });
  it("accepts a plain record and the first array value", () => {
    expect(extractUtm({ utm_source: ["a", "b"], utm_content: "c" })).toEqual({ source: "a", content: "c" });
  });
});

describe("resolvePreselection", () => {
  const placements = [{ id: "p1", slug: "osu-wall", format: "WALL" as const }];
  it("ignores placement when inventory is disabled", () => {
    expect(resolvePreselection({ placement: "osu-wall", format: "screen" }, placements, false)).toEqual({ interest: "SCREEN" });
  });
  it("uses an eligible placement and its format", () => {
    expect(resolvePreselection({ placement: "osu-wall", format: "screen" }, placements, true)).toEqual({ placementId: "p1", interest: "WALL" });
  });
  it("accepts a placement id as well as a slug", () => {
    expect(resolvePreselection({ placement: "P1" }, placements, true)).toEqual({ placementId: "p1", interest: "WALL" });
  });
  it("ignores unknown placement and invalid format", () => {
    expect(resolvePreselection({ placement: "nope", format: "billboard" }, placements, true)).toEqual({});
  });
});

describe("mapResponse", () => {
  it("shows success only for a 201 with a well formed reference", () => {
    expect(mapResponse(201, { data: { reference: "KX-ABCD2345", received: true } })).toEqual({ kind: "success", reference: "KX-ABCD2345" });
    expect(mapResponse(201, { data: { reference: "oops" } }).kind).toBe("error");
    expect(mapResponse(201, null).kind).toBe("error");
    expect(mapResponse(200, { data: { reference: "KX-ABCD2345" } }).kind).toBe("error");
  });
  it("maps 422 field errors and the generic honeypot case", () => {
    expect(mapResponse(422, { error: { fields: { email: "Bad", idempotencyKey: "x" } } })).toMatchObject({ kind: "invalid", fields: { email: "Bad" } });
    const generic = mapResponse(422, { error: { fields: {} } });
    expect(generic).toMatchObject({ kind: "invalid", fields: {} });
    expect(generic.kind === "invalid" && generic.message).toMatch(/could not send/);
  });
  it("maps 429 with Retry-After text", () => {
    const outcome = mapResponse(429, { error: {} }, "600");
    expect(outcome).toMatchObject({ kind: "rate_limited", retryAfterSeconds: 600 });
    expect(outcome.kind === "rate_limited" && outcome.message).toContain("about 10 minutes");
  });
  it("maps 503, 409 and unknown statuses", () => {
    expect(mapResponse(503, {}).kind).toBe("unavailable");
    expect(mapResponse(409, {}).kind).toBe("conflict");
    expect(mapResponse(500, {}).kind).toBe("error");
    expect(mapResponse(403, {}).kind).toBe("error");
  });
  it("resets the captcha after any failure and retires the key only on success or 409", () => {
    expect(needsFreshCaptcha(mapResponse(201, { data: { reference: "KX-ABCD2345" } }))).toBe(false);
    for (const status of [409, 422, 429, 503, 500]) expect(needsFreshCaptcha(mapResponse(status, {}))).toBe(true);
    expect(retiresKey(mapResponse(409, {}))).toBe(true);
    expect(retiresKey(mapResponse(429, {}))).toBe(false);
    expect(retiresKey(mapResponse(503, {}))).toBe(false);
  });
});

describe("retryAfterText", () => {
  it("formats seconds, minutes and hours", () => {
    expect(retryAfterText(undefined)).toBe("Please try again later.");
    expect(retryAfterText(20)).toBe("Please try again in less than a minute.");
    expect(retryAfterText(61)).toBe("Please try again in about 2 minutes.");
    expect(retryAfterText(3600)).toBe("Please try again in about 1 hour.");
    expect(retryAfterText(7300)).toBe("Please try again in about 3 hours.");
  });
});

describe("idempotency key persistence", () => {
  const fp = (p: Record<string, unknown>) => payloadFingerprint(p);
  it("reuses the key for an unchanged payload, even when the captcha token changes", () => {
    const storage = memoryStorage();
    let n = 0;
    const create = () => `key-${++n}`;
    const first = resolveIdempotencyKey(storage, "ADVERTISER", fp({ a: 1, captchaToken: "t1" }), create);
    const retry = resolveIdempotencyKey(storage, "ADVERTISER", fp({ a: 1, captchaToken: "t2" }), create);
    expect(retry).toBe(first);
    expect(n).toBe(1);
  });
  it("creates a new key when the payload changes", () => {
    const storage = memoryStorage();
    let n = 0;
    const create = () => `key-${++n}`;
    const first = resolveIdempotencyKey(storage, "HOST", fp({ a: 1 }), create);
    expect(resolveIdempotencyKey(storage, "HOST", fp({ a: 2 }), create)).not.toBe(first);
  });
  it("creates a new key after the key is cleared (success or 409)", () => {
    const storage = memoryStorage();
    let n = 0;
    const create = () => `key-${++n}`;
    const first = resolveIdempotencyKey(storage, "HOST", fp({ a: 1 }), create);
    clearIdempotencyKey(storage, "HOST");
    expect(resolveIdempotencyKey(storage, "HOST", fp({ a: 1 }), create)).not.toBe(first);
  });
  it("keeps the two forms separate", () => {
    const storage = memoryStorage();
    let n = 0;
    const create = () => `key-${++n}`;
    const a = resolveIdempotencyKey(storage, "HOST", fp({ a: 1 }), create);
    const b = resolveIdempotencyKey(storage, "ADVERTISER", fp({ a: 1 }), create);
    expect(a).not.toBe(b);
  });
  it("survives corrupt or throwing storage", () => {
    const corrupt = memoryStorage();
    corrupt.data.set("keryx.idempotency.HOST", "{not json");
    expect(resolveIdempotencyKey(corrupt, "HOST", "x", () => "fresh-key-1")).toBe("fresh-key-1");
    const throwing: KeyStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(resolveIdempotencyKey(throwing, "HOST", "x", () => "fresh-key-2")).toBe("fresh-key-2");
    expect(() => clearIdempotencyKey(throwing, "HOST")).not.toThrow();
    expect(resolveIdempotencyKey(null, "HOST", "x", () => "fresh-key-3")).toBe("fresh-key-3");
  });
  it("generates a key matching the API format with crypto.randomUUID", () => {
    expect(resolveIdempotencyKey(null, "HOST", "x")).toMatch(/^[A-Za-z0-9_\-:.]{8,128}$/);
  });
});
