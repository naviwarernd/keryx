import { describe, expect, it, vi } from "vitest";
import { TestAdapterInProductionError } from "./adapters";
import { TurnstileUnavailableError, verifyTurnstile } from "./turnstile";

const live = { APP_ENV: "production", EMAIL_MODE: "resend", TURNSTILE_SECRET_KEY: "live-secret-value" } as const; // secret-scan: allow synthetic fixture
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("verifyTurnstile", () => {
  it("returns true on success and posts the secret and token", async () => {
    const fetchImpl = vi.fn(async () => json({ success: true }));
    expect(await verifyTurnstile("tok", live, fetchImpl as unknown as typeof fetch)).toBe(true);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(String(init.body)).toContain("response=tok");
    expect(String(init.body)).not.toContain("remoteip");
  });
  it("returns false for a rejected token", async () => {
    const fetchImpl = async () => json({ success: false, "error-codes": ["invalid-input-response"] });
    expect(await verifyTurnstile("tok", live, fetchImpl as unknown as typeof fetch)).toBe(false);
  });
  it.each([
    ["network error", async () => { throw new Error("boom"); }],
    ["HTTP 500", async () => json({}, 500)],
    ["bad JSON", async () => new Response("<html>", { status: 200 })],
    ["unexpected shape", async () => json({ ok: true })],
    ["provider internal error", async () => json({ success: false, "error-codes": ["internal-error"] })],
    ["bad secret", async () => json({ success: false, "error-codes": ["invalid-input-secret"] })],
  ])("fails closed on %s", async (_name, fetchImpl) => {
    await expect(verifyTurnstile("tok", live, fetchImpl as unknown as typeof fetch)).rejects.toBeInstanceOf(TurnstileUnavailableError);
  });
  it("fails closed without a secret", async () => {
    await expect(verifyTurnstile("tok", { ...live, TURNSTILE_SECRET_KEY: undefined })).rejects.toBeInstanceOf(TurnstileUnavailableError);
  });
  it("uses the offline test adapter with Cloudflare dummy secrets outside production", async () => {
    const fetchImpl = vi.fn();
    const env = { APP_ENV: "development", EMAIL_MODE: "log", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" } as const;
    expect(await verifyTurnstile("anything", env, fetchImpl as unknown as typeof fetch)).toBe(true);
    expect(await verifyTurnstile("anything", { ...env, TURNSTILE_SECRET_KEY: "2x0000000000000000000000000000000AA" }, fetchImpl as unknown as typeof fetch)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("refuses the test adapter in production", async () => {
    await expect(
      verifyTurnstile("t", { ...live, TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" }),
    ).rejects.toBeInstanceOf(TestAdapterInProductionError);
  });
});
