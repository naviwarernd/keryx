import { describe, expect, it } from "vitest";
import { logEvent, redactFields } from "./logger";
import { hmacHex, trustedSource } from "./client-source";

describe("logger", () => {
  it("drops personal and secret looking keys", () => {
    const out = redactFields({ requestId: "r1", email: "a@b.co", phone: "+1", name: "x", captchaToken: "t", ip: "1.1.1.1", brief: "b", status: 201, code: "OK" });
    expect(out).toEqual({ requestId: "r1", status: 201, code: "OK" });
  });
  it("emits one JSON line", () => {
    const lines: string[] = [];
    logEvent("info", "x", { requestId: "r", email: "a@b.co" }, (l) => lines.push(l));
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: "info", message: "x", requestId: "r" });
    expect(lines[0]).not.toContain("a@b.co");
  });
});

describe("client source", () => {
  it("never reads x-forwarded-for", () => {
    expect(trustedSource(new Headers({ "x-forwarded-for": "6.6.6.6" }))).toBe("unknown");
  });
  it("prefers the platform header", () => {
    expect(trustedSource(new Headers({ "x-real-ip": "1.2.3.4", "x-vercel-forwarded-for": "5.6.7.8", "x-forwarded-for": "9.9.9.9" }))).toBe("5.6.7.8");
    expect(trustedSource(new Headers({ "x-real-ip": "1.2.3.4" }))).toBe("1.2.3.4");
  });
  it("hmac is keyed, domain separated and does not contain the input", () => {
    const a = hmacHex("s".repeat(32), "d", "1.2.3.4");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain("1.2.3.4");
    expect(hmacHex("t".repeat(32), "d", "1.2.3.4")).not.toBe(a);
    expect(hmacHex("s".repeat(32), "e", "1.2.3.4")).not.toBe(a);
  });
});
