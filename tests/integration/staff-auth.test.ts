import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvent, session, staff, user } from "../../src/db/schema";
import { resolveStaffAccess } from "../../src/modules/identity/access";
import { createAuth, type Auth } from "../../src/modules/identity/auth";
import { bootstrapAdmin, BootstrapError } from "../../src/modules/identity/bootstrap";
import { buildAuthConfig, SESSION_EXPIRES_IN_SECONDS } from "../../src/modules/identity/config";
import { revokeStaff, RevocationError } from "../../src/modules/identity/revocation";
import { assertTestHelpersAllowed, createTestSessionCookie, createTestUser } from "../../src/modules/identity/testing";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { runMigrations } from "../../src/db/migrate";
import { createEmptyDatabase } from "./helpers/database";

const SECRET = randomBytes(32).toString("hex");
const ORIGIN = "http://localhost:3000";
const env = { APP_ENV: "test", NODE_ENV: "test" };

let database: TestDatabase;
let auth: Auth;
// The integration db is a drizzle NodePgDatabase over the same schema as the app Database type.
const db = () => database.db as never;

beforeAll(async () => {
  process.env.APP_ENV = "test";
  database = await createMigratedDatabase();
  auth = createAuth(
    db(),
    buildAuthConfig({ APP_ENV: "test", APP_URL: ORIGIN, BETTER_AUTH_SECRET: SECRET, BETTER_AUTH_URL: undefined, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }),
  );
});
afterAll(async () => {
  await database.drop();
});

const email = () => `u${randomBytes(4).toString("hex")}@example.test`;
const check = async (cookie?: string) =>
  resolveStaffAccess(new Headers(cookie ? { cookie } : {}), { auth, db: db() });

async function staffUser(opts: { verified?: boolean; role?: "ADMIN" | "OPERATOR"; active?: boolean } = {}) {
  const u = await createTestUser(db(), { email: email(), emailVerified: opts.verified ?? true }, env);
  await database.db.insert(staff).values({ userId: u.id, role: opts.role ?? "ADMIN", active: opts.active ?? true });
  const cookie = await createTestSessionCookie(db(), { userId: u.id, secret: SECRET }, env);
  return { ...u, cookie };
}

describe("staff access on every call", () => {
  it("denies anonymous callers", async () => {
    expect(await check()).toEqual({ allowed: false, reason: "NO_SESSION" });
  });
  it("denies a forged cookie", async () => {
    expect(await check("better-auth.session_token=forged.token")).toEqual({ allowed: false, reason: "NO_SESSION" });
  });
  it("denies a signed-in user with no staff row (no privilege from sign-in)", async () => {
    const u = await createTestUser(db(), { email: email() }, env);
    const cookie = await createTestSessionCookie(db(), { userId: u.id, secret: SECRET }, env);
    expect(await check(cookie)).toEqual({ allowed: false, reason: "NOT_STAFF" });
  });
  it("denies an unverified email even with an active ADMIN row", async () => {
    const s = await staffUser({ verified: false });
    expect(await check(s.cookie)).toEqual({ allowed: false, reason: "EMAIL_UNVERIFIED" });
  });
  it("denies inactive staff", async () => {
    const s = await staffUser({ active: false });
    expect(await check(s.cookie)).toEqual({ allowed: false, reason: "STAFF_INACTIVE" });
  });
  it("denies a role that is not ADMIN", async () => {
    const s = await staffUser({ role: "OPERATOR" });
    expect(await check(s.cookie)).toEqual({ allowed: false, reason: "ROLE_NOT_ALLOWED" });
  });
  it("denies a session past its expiry with SESSION_EXPIRED (policy path reached)", async () => {
    // Better Auth filters expired rows itself, so feed the service a session that is valid for the
    // library but expired by the service clock. Only the service-level expiry check can deny this.
    const u = await createTestUser(db(), { email: email() }, env);
    await database.db.insert(staff).values({ userId: u.id, role: "ADMIN" });
    const cookie = await createTestSessionCookie(db(), { userId: u.id, secret: SECRET }, env);
    const headers = new Headers({ cookie });
    expect(await resolveStaffAccess(headers, { auth, db: db() })).toMatchObject({ allowed: true });
    const expiredAuth = {
      api: { getSession: async () => ({ session: { userId: u.id, expiresAt: new Date(Date.now() - 1000) } }) },
    } as unknown as Auth;
    expect(await resolveStaffAccess(headers, { auth: expiredAuth, db: db() })).toEqual({ allowed: false, reason: "SESSION_EXPIRED" });
    const later = () => new Date(Date.now() + SESSION_EXPIRES_IN_SECONDS * 1000 + 1000);
    expect(await resolveStaffAccess(headers, { auth, db: db(), now: later })).toEqual({ allowed: false, reason: "SESSION_EXPIRED" });
  });
  it("denies a session row that is already expired in the database", async () => {
    const u = await createTestUser(db(), { email: email() }, env);
    await database.db.insert(staff).values({ userId: u.id, role: "ADMIN" });
    const cookie = await createTestSessionCookie(db(), { userId: u.id, secret: SECRET, expiresAt: new Date(Date.now() - 1000) }, env);
    expect(await check(cookie)).toEqual({ allowed: false, reason: "NO_SESSION" });
  });
  it("allows an active, verified ADMIN", async () => {
    const s = await staffUser();
    expect(await check(s.cookie)).toMatchObject({ allowed: true, userId: s.id, role: "ADMIN" });
  });
  it("applies a change on the very next call (verification removed, staff deactivated)", async () => {
    const s = await staffUser();
    expect((await check(s.cookie)).allowed).toBe(true);
    await database.db.update(user).set({ emailVerified: false }).where(eq(user.id, s.id));
    expect(await check(s.cookie)).toEqual({ allowed: false, reason: "EMAIL_UNVERIFIED" });
    await database.db.update(user).set({ emailVerified: true }).where(eq(user.id, s.id));
    expect((await check(s.cookie)).allowed).toBe(true);
    await database.db.update(staff).set({ active: false }).where(eq(staff.userId, s.id));
    expect(await check(s.cookie)).toEqual({ allowed: false, reason: "STAFF_INACTIVE" });
  });
});

describe("revocation", () => {
  it("deactivates staff, deletes sessions and denies the next request", async () => {
    const actor = await staffUser();
    const target = await staffUser();
    expect((await check(target.cookie)).allowed).toBe(true);
    const result = await revokeStaff(db(), { userId: target.id, actorId: actor.id });
    expect(result).toEqual({ revoked: true, sessionsDeleted: 1 });
    expect(await check(target.cookie)).toEqual({ allowed: false, reason: "NO_SESSION" });
    expect(await database.db.select().from(session).where(eq(session.userId, target.id))).toHaveLength(0);
    const [row] = await database.db.select().from(staff).where(eq(staff.userId, target.id));
    expect(row).toMatchObject({ active: false, version: 2 });
    const events = await database.db.select().from(auditEvent).where(eq(auditEvent.entityId, target.id));
    expect(events.map((e) => e.action)).toContain("STAFF_REVOKED");
    // A new session for a revoked account is still denied by the active check.
    const again = await createTestSessionCookie(db(), { userId: target.id, secret: SECRET }, env);
    expect(await check(again)).toEqual({ allowed: false, reason: "STAFF_INACTIVE" });
  });
  it("reports nothing revoked for a non-staff target", async () => {
    const actor = await staffUser();
    const u = await createTestUser(db(), { email: email() }, env);
    expect(await revokeStaff(db(), { userId: u.id, actorId: actor.id })).toEqual({ revoked: false, sessionsDeleted: 0 });
  });
  it("rejects an actor who is not an active ADMIN", async () => {
    const admin = await staffUser();
    const target = await staffUser();
    const plain = await createTestUser(db(), { email: email() }, env);
    const operator = await staffUser({ role: "OPERATOR" });
    const inactive = await staffUser({ active: false });
    for (const actorId of [plain.id, operator.id, inactive.id, "missing-user"]) {
      await expect(revokeStaff(db(), { userId: target.id, actorId })).rejects.toMatchObject({ code: "ACTOR_NOT_ACTIVE_ADMIN" });
    }
    await expect(revokeStaff(db(), { userId: target.id, actorId: plain.id })).rejects.toBeInstanceOf(RevocationError);
    const [row] = await database.db.select().from(staff).where(eq(staff.userId, target.id));
    expect(row).toMatchObject({ active: true, version: 1 });
    expect((await check(admin.cookie)).allowed).toBe(true);
  });
  describe("last active ADMIN", () => {
    let lone: TestDatabase;
    beforeAll(async () => {
      lone = await createMigratedDatabase();
    });
    afterAll(async () => {
      await lone.drop();
    });
    const ldb = () => lone.db as never;
    const admin = async (active = true, role: "ADMIN" | "OPERATOR" = "ADMIN") => {
      const u = await createTestUser(ldb(), { email: email() }, env);
      await lone.db.insert(staff).values({ userId: u.id, role, active });
      return u;
    };
    const activeAdmins = async () => (await lone.db.select().from(staff)).filter((r) => r.role === "ADMIN" && r.active);

    it("refuses to revoke the only active ADMIN (even by itself), keeps sessions and writes no audit event", async () => {
      await lone.db.delete(staff);
      const a = await admin();
      await createTestSessionCookie(ldb(), { userId: a.id, secret: SECRET }, env);
      await expect(revokeStaff(ldb(), { userId: a.id, actorId: a.id })).rejects.toMatchObject({ code: "LAST_ACTIVE_ADMIN" });
      expect(await activeAdmins()).toHaveLength(1);
      expect(await lone.db.select().from(session).where(eq(session.userId, a.id))).toHaveLength(1);
      expect(await lone.db.select().from(auditEvent).where(eq(auditEvent.entityId, a.id))).toHaveLength(0);
    });
    it("revokes an ADMIN when another active ADMIN remains, and an OPERATOR when only one ADMIN exists", async () => {
      await lone.db.delete(staff);
      const a = await admin();
      const b = await admin();
      expect(await revokeStaff(ldb(), { userId: b.id, actorId: a.id })).toMatchObject({ revoked: true });
      expect(await activeAdmins()).toHaveLength(1);
      const op = await admin(true, "OPERATOR");
      expect(await revokeStaff(ldb(), { userId: op.id, actorId: a.id })).toMatchObject({ revoked: true });
      await expect(revokeStaff(ldb(), { userId: a.id, actorId: a.id })).rejects.toMatchObject({ code: "LAST_ACTIVE_ADMIN" });
    });
    it("cannot leave zero active ADMINs when the two remaining ADMINs revoke each other concurrently", async () => {
      for (let i = 0; i < 5; i += 1) {
        await lone.db.delete(staff);
        const a = await admin();
        const b = await admin();
        const results = await Promise.allSettled([
          revokeStaff(ldb(), { userId: b.id, actorId: a.id }),
          revokeStaff(ldb(), { userId: a.id, actorId: b.id }),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
        expect(rejected.reason).toBeInstanceOf(RevocationError);
        expect(await activeAdmins()).toHaveLength(1);
      }
    });
  });
});

describe("owner bootstrap", () => {
  let bootDb: TestDatabase;
  beforeAll(async () => {
    bootDb = await createMigratedDatabase();
  });
  afterAll(async () => {
    await bootDb.drop();
  });
  const bdb = () => bootDb.db as never;

  it("refuses without an identity", async () => {
    await expect(bootstrapAdmin(bdb(), {} as never)).rejects.toMatchObject({ code: "NO_IDENTITY" });
  });
  it("refuses unknown and unverified users", async () => {
    await expect(bootstrapAdmin(bdb(), { userId: "nope" })).rejects.toMatchObject({ code: "USER_NOT_FOUND" });
    const unverified = await createTestUser(bdb(), { email: email(), emailVerified: false }, env);
    await expect(bootstrapAdmin(bdb(), { userId: unverified.id })).rejects.toMatchObject({ code: "EMAIL_UNVERIFIED" });
    expect(await bootDb.db.select().from(staff)).toHaveLength(0);
  });
  it("creates the ADMIN once with an audit event, is idempotent, and refuses a different user", async () => {
    const owner = await createTestUser(bdb(), { email: "Owner@Example.test" }, env);
    expect(await bootstrapAdmin(bdb(), { email: "owner@example.test" })).toEqual({ outcome: "CREATED", userId: owner.id });
    expect(await bootstrapAdmin(bdb(), { userId: owner.id })).toEqual({ outcome: "ALREADY_ADMIN", userId: owner.id });
    expect(await bootDb.db.select().from(staff)).toHaveLength(1);
    const events = await bootDb.db.select().from(auditEvent).where(eq(auditEvent.entityId, owner.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: "STAFF_BOOTSTRAP_ADMIN", actorType: "SYSTEM" });

    const other = await createTestUser(bdb(), { email: email() }, env);
    await expect(bootstrapAdmin(bdb(), { userId: other.id })).rejects.toBeInstanceOf(BootstrapError);
    await expect(bootstrapAdmin(bdb(), { userId: other.id })).rejects.toMatchObject({ code: "OTHER_ADMIN_EXISTS" });
    expect(await bootDb.db.select().from(staff)).toHaveLength(1);
  });
  it("lets only one of two concurrent bootstraps win", async () => {
    const fresh = await createMigratedDatabase();
    try {
      const a = await createTestUser(fresh.db as never, { email: email() }, env);
      const b = await createTestUser(fresh.db as never, { email: email() }, env);
      const results = await Promise.allSettled([bootstrapAdmin(fresh.db as never, { userId: a.id }), bootstrapAdmin(fresh.db as never, { userId: b.id })]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await fresh.db.select().from(staff)).toHaveLength(1);
    } finally {
      await fresh.drop();
    }
  });
  it("does not grant a reactivation of a revoked admin", async () => {
    const fresh = await createMigratedDatabase();
    try {
      const a = await createTestUser(fresh.db as never, { email: email() }, env);
      await bootstrapAdmin(fresh.db as never, { userId: a.id });
      await fresh.db.update(staff).set({ active: false }).where(eq(staff.userId, a.id));
      await expect(bootstrapAdmin(fresh.db as never, { userId: a.id })).rejects.toMatchObject({ code: "STAFF_RECORD_CONFLICT" });
    } finally {
      await fresh.drop();
    }
  });
});

describe("auth configuration and routes", () => {
  it("uses 7 day database sessions with no cookie cache", () => {
    expect(SESSION_EXPIRES_IN_SECONDS).toBe(7 * 24 * 60 * 60);
    expect(auth.options.session).toMatchObject({ expiresIn: SESSION_EXPIRES_IN_SECONDS, cookieCache: { enabled: false } });
  });
  it("trusts only the configured origin", () => {
    expect(auth.options.trustedOrigins).toEqual(["http://localhost:3000"]);
  });
  it("a new session row expires in 7 days when Better Auth creates it", async () => {
    const ctx = await auth.$context;
    const u = await createTestUser(db(), { email: email() }, env);
    const created = await ctx.internalAdapter.createSession(u.id);
    const ttl = created.expiresAt.getTime() - Date.now();
    expect(Math.abs(ttl - SESSION_EXPIRES_IN_SECONDS * 1000)).toBeLessThan(60_000);
  });
  it("blocks a cross-origin POST to /api/auth", async () => {
    const s = await staffUser();
    for (const origin of ["https://evil.example", "http://localhost:3001", "null"]) {
      const response = await auth.handler(
        new Request(`${ORIGIN}/api/auth/sign-out`, { method: "POST", headers: { origin, cookie: s.cookie, "content-type": "application/json" }, body: "{}" }),
      );
      expect(response.status).toBe(403);
    }
    expect((await check(s.cookie)).allowed).toBe(true);
  });
  it("blocks a cross-origin social sign-in request and a hostile callback URL", async () => {
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ provider: "google", callbackURL: "https://evil.example/" }),
      }),
    );
    expect(response.status).toBe(403);
  });
  it("ignores a spoofed Host header for origin trust (Host isolated from Origin)", async () => {
    const s = await staffUser();
    // Trusted Origin with a hostile Host: must be accepted, so Host plays no part in trust.
    const accepted = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-out`, { method: "POST", headers: { host: "evil.example", origin: ORIGIN, cookie: s.cookie, "content-type": "application/json" }, body: "{}" }),
    );
    expect(accepted.status).toBe(200);
    // Hostile Origin with a Host that matches it: still rejected, so a matching Host cannot make an origin trusted.
    const s2 = await staffUser();
    const rejected = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-out`, { method: "POST", headers: { host: "evil.example", origin: "https://evil.example", cookie: s2.cookie, "content-type": "application/json" }, body: "{}" }),
    );
    expect(rejected.status).toBe(403);
    expect((await check(s2.cookie)).allowed).toBe(true);
  });
  it("accepts a same-origin sign-out and the session is gone afterwards", async () => {
    const s = await staffUser();
    const response = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-out`, { method: "POST", headers: { origin: ORIGIN, cookie: s.cookie, "content-type": "application/json" }, body: "{}" }),
    );
    expect(response.status).toBe(200);
    expect(await check(s.cookie)).toEqual({ allowed: false, reason: "NO_SESSION" });
  });
});

describe("test helpers are impossible in production", () => {
  it.each([{ APP_ENV: "production", NODE_ENV: "production" }, { APP_ENV: "production" }, { APP_ENV: "preview" }, { APP_ENV: "development" }, {}, { APP_ENV: "test", NODE_ENV: "production" }])(
    "refuses with %j",
    async (e) => {
      expect(() => assertTestHelpersAllowed(e)).toThrow();
      await expect(createTestUser(db(), { email: email() }, e)).rejects.toThrow();
      await expect(createTestSessionCookie(db(), { userId: "x", secret: SECRET }, e)).rejects.toThrow();
    },
  );
});

describe("migrations", () => {
  it("apply from an empty database and create the auth tables", async () => {
    const empty = await createEmptyDatabase();
    try {
      await runMigrations(empty.url);
      const { rows } = await empty.pool.query("select table_name from information_schema.tables where table_schema='public' and table_name in ('user','session','account','verification','staff')");
      expect(rows).toHaveLength(5);
    } finally {
      await empty.drop();
    }
  });
});
