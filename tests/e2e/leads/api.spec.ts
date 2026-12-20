import { apiBody, db, expect, leadsByEmail, test } from "./helpers";

// Direct API tests against the built, leads-enabled app and its disposable database.
const ORIGIN = () => `http://127.0.0.1:${process.env.E2E_LEADS_PORT ?? 3101}`;

test.describe("POST /api/v1/leads", () => {
  test("creates a lead, then replays the same key without a second row", async ({ request, email, ip }) => {
    const headers = { origin: ORIGIN(), "x-real-ip": ip, "idempotency-key": `api-key-${ip}-1` };
    const first = await request.post("/api/v1/leads", { headers, data: apiBody(email) });
    expect(first.status()).toBe(201);
    const created = (await first.json()) as { data: { reference: string } };
    expect(created.data.reference).toMatch(/^KX-[A-Z0-9]{8}$/);

    const replay = await request.post("/api/v1/leads", { headers, data: apiBody(email, { captchaToken: "ANOTHER.TOKEN" }) });
    expect(replay.status()).toBe(201);
    expect(replay.headers()["idempotent-replay"]).toBe("true");
    expect(((await replay.json()) as { data: { reference: string } }).data.reference).toBe(created.data.reference);
    expect(await leadsByEmail(email)).toHaveLength(1);
  });

  test("same key with a different payload is a 409 and stores nothing new", async ({ request, email, ip }) => {
    const headers = { origin: ORIGIN(), "x-real-ip": ip, "idempotency-key": `api-key-${ip}-2` };
    expect((await request.post("/api/v1/leads", { headers, data: apiBody(email) })).status()).toBe(201);
    const conflict = await request.post("/api/v1/leads", { headers, data: apiBody(email, { organization: "Other Co" }) });
    expect(conflict.status()).toBe(409);
    expect(await leadsByEmail(email)).toHaveLength(1);
  });

  test("rejects an untrusted origin, a bad body and a honeypot hit", async ({ request, email, ip }) => {
    const base = { "x-real-ip": ip, "idempotency-key": `api-key-${ip}-3` };
    expect((await request.post("/api/v1/leads", { headers: { ...base, origin: "https://evil.example" }, data: apiBody(email) })).status()).toBe(403);
    const invalid = await request.post("/api/v1/leads", { headers: { ...base, origin: ORIGIN() }, data: apiBody(email, { name: "" }) });
    expect(invalid.status()).toBe(422);
    expect(((await invalid.json()) as { error: { fields: Record<string, string> } }).error.fields.name).toBeTruthy();
    const spam = await request.post("/api/v1/leads", { headers: { ...base, origin: ORIGIN() }, data: apiBody(email, { honeypot: "x" }) });
    expect(spam.status()).toBe(422);
    expect(await leadsByEmail(email)).toHaveLength(0);
  });

  test("the sixth request in 15 minutes from one source is a 429 with Retry-After", async ({ request, email, ip }) => {
    const headers = { origin: ORIGIN(), "x-real-ip": ip };
    for (let i = 0; i < 5; i++) {
      const response = await request.post("/api/v1/leads", { headers: { ...headers, "idempotency-key": `api-key-${ip}-r${i}` }, data: apiBody(email, { name: "" }) });
      expect(response.status()).toBe(422);
    }
    const limited = await request.post("/api/v1/leads", { headers: { ...headers, "idempotency-key": `api-key-${ip}-r6` }, data: apiBody(email) });
    expect(limited.status()).toBe(429);
    expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
    expect(await leadsByEmail(email)).toHaveLength(0);
  });

  test("the database holds no raw source address", async () => {
    const { rows } = await db().query("select count(*)::int as n from rate_limit_window where key_hmac ~ '^10\\.'");
    expect(rows[0].n).toBe(0);
  });
});
