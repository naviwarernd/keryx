import { describe, expect, it, vi } from "vitest";
import { TestAdapterInProductionError } from "@/lib/adapters";
import { createEmailAdapter, EmailConfigError } from "./index";
import { LogEmailAdapter } from "./log";
import { mapResendStatus, RESEND_ENDPOINT, ResendEmailAdapter } from "./resend";
import { EmailSendError } from "./types";
import { backoffMs, MAX_ATTEMPTS } from "../worker";

const msg = { to: "visitor@example.test", subject: "S", text: "T", html: "<p>T</p>", idempotencyKey: "lead.created:abc" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("ResendEmailAdapter (mocked fetch, the real API is not called)", () => {
  it("posts with bearer auth and the Idempotency-Key from the event key", async () => {
    const fetchMock = vi.fn(async () => json({ id: "re_123" }));
    const adapter = new ResendEmailAdapter({ apiKey: "k", from: "Keryx <a@example.test>" }, fetchMock);
    await expect(adapter.send(msg)).resolves.toEqual({ id: "re_123" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RESEND_ENDPOINT);
    const headers = init.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("lead.created:abc");
    expect(headers.Authorization).toBe("Bearer k");
    expect(JSON.parse(init.body as string)).toMatchObject({ to: ["visitor@example.test"], subject: "S" });
  });

  it.each([
    [401, "PROVIDER_AUTH", false],
    [403, "PROVIDER_AUTH", false],
    [429, "PROVIDER_RATE_LIMITED", false],
    [409, "PROVIDER_CONFLICT", false],
    [422, "PROVIDER_REJECTED", true],
    [400, "PROVIDER_REJECTED", true],
    [500, "PROVIDER_ERROR", false],
    [503, "PROVIDER_ERROR", false],
  ])("maps status %i to %s without leaking the provider message", async (status, code, permanent) => {
    const adapter = new ResendEmailAdapter({ apiKey: "k", from: "f" }, async () => json({ message: "secret visitor@example.test detail" }, status));
    const error = await adapter.send(msg).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(error).toMatchObject({ code, permanent });
    expect(String((error as Error).message)).not.toMatch(/secret|example/);
    expect(mapResendStatus(status).code).toBe(code);
  });

  it("treats a 409 payload mismatch as permanent and a concurrent 409 as transient", async () => {
    const mismatch = new ResendEmailAdapter({ apiKey: "k", from: "f" }, async () => json({ name: "invalid_idempotent_request", message: "x" }, 409));
    await expect(mismatch.send(msg)).rejects.toMatchObject({ code: "PROVIDER_CONFLICT", permanent: true });
    const concurrent = new ResendEmailAdapter({ apiKey: "k", from: "f" }, async () => json({ name: "concurrent_idempotent_requests", message: "x" }, 409));
    await expect(concurrent.send(msg)).rejects.toMatchObject({ code: "PROVIDER_CONFLICT", permanent: false });
  });

  it("maps network and timeout failures and bad success bodies", async () => {
    const net = new ResendEmailAdapter({ apiKey: "k", from: "f" }, async () => { throw new TypeError("boom to visitor@example.test"); });
    await expect(net.send(msg)).rejects.toMatchObject({ code: "PROVIDER_NETWORK" });
    const slow = new ResendEmailAdapter({ apiKey: "k", from: "f" }, (_u, init) => new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))), 5);
    await expect(slow.send(msg)).rejects.toMatchObject({ code: "PROVIDER_TIMEOUT" });
    const bad = new ResendEmailAdapter({ apiKey: "k", from: "f" }, async () => json({ nope: 1 }));
    await expect(bad.send(msg)).rejects.toMatchObject({ code: "PROVIDER_ERROR" });
  });
});

describe("LogEmailAdapter", () => {
  it("returns a deterministic id, makes no network call and logs no PII", async () => {
    const lines: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const adapter = new LogEmailAdapter("test", (l) => lines.push(l));
    const a = await adapter.send(msg);
    expect(a).toEqual(await adapter.send(msg));
    expect(a.id).toMatch(/^log_[0-9a-f]{16}$/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lines.join("")).not.toMatch(/visitor|example\.test/);
    fetchSpy.mockRestore();
  });
  it("is rejected in production", () => {
    expect(() => new LogEmailAdapter("production")).toThrow(TestAdapterInProductionError);
  });
});

describe("adapter selection", () => {
  const base = { TURNSTILE_SECRET_KEY: undefined, RESEND_API_KEY: undefined, EMAIL_FROM: undefined, LEAD_NOTIFICATION_TO: undefined };
  it("uses the log adapter outside production", () => {
    expect(createEmailAdapter({ ...base, APP_ENV: "development", EMAIL_MODE: "log" }).kind).toBe("log");
  });
  it("fails closed in production for log mode and for resend without settings", () => {
    expect(() => createEmailAdapter({ ...base, APP_ENV: "production", EMAIL_MODE: "log" })).toThrow(TestAdapterInProductionError);
    expect(() => createEmailAdapter({ ...base, APP_ENV: "production", EMAIL_MODE: "resend" })).toThrow(EmailConfigError);
    expect(() => createEmailAdapter({ ...base, APP_ENV: "production", EMAIL_MODE: "resend", RESEND_API_KEY: "k", EMAIL_FROM: "f" })).toThrow(/LEAD_NOTIFICATION_TO/);
  });
  it("builds resend when fully configured", () => {
    const env = { ...base, APP_ENV: "production", EMAIL_MODE: "resend", RESEND_API_KEY: "k", EMAIL_FROM: "f", LEAD_NOTIFICATION_TO: "t" } as const;
    expect(createEmailAdapter(env).kind).toBe("resend");
  });
});

describe("backoff", () => {
  it("doubles from one minute and caps at one hour", () => {
    expect([1, 2, 3, 4, 5].map(backoffMs)).toEqual([60_000, 120_000, 240_000, 480_000, 960_000]);
    expect(backoffMs(20)).toBe(3_600_000);
    expect(backoffMs(0)).toBe(60_000);
    expect(MAX_ATTEMPTS).toBe(5);
  });
});
