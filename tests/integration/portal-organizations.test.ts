import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedDatabase, type TestDatabase } from "./helpers/database";
import { callRoute, closeAppDb, configureAppEnv, makeStaff, SECRET, unverify, type TestStaff } from "./helpers/admin";
import { requestHeaders } from "./helpers/request-context";
import { insertBookingFixture } from "./helpers/release-b";

vi.mock("next/headers", async () => {
  const h = await import("./helpers/request-context");
  return { headers: async () => h.requestHeaders.current };
});

import * as orgsRoute from "../../src/app/api/v1/admin/organizations/route";
import * as orgRoute from "../../src/app/api/v1/admin/organizations/[id]/route";
import * as inviteRoute from "../../src/app/api/v1/admin/organizations/[id]/invite/route";
import * as revokeInvRoute from "../../src/app/api/v1/admin/organizations/[id]/invitations/[invId]/revoke/route";
import * as revokeMemberRoute from "../../src/app/api/v1/admin/organizations/[id]/members/[userId]/revoke/route";
import * as acceptRoute from "../../src/app/api/v1/portal/invitations/accept/route";
import { getDb } from "../../src/db/client";
import { getAuth } from "../../src/modules/identity/auth";
import { CapabilityDeniedError, MemberAccessError, requireMember, requireMemberCapability } from "../../src/modules/identity/membership-access";
import { getOwnBooking, getOwnOrganization, listOwnBookings } from "../../src/modules/organizations/portal-queries";
import { createTestSessionCookie } from "../../src/modules/identity/testing";
import { requireStaff, StaffAccessError } from "../../src/modules/identity/access";

let database: TestDatabase;
let admin: TestStaff;
let otherAdmin: TestStaff;
let orgA: string;
let orgB: string;

type Json = { data: Record<string, unknown> & { items?: Record<string, unknown>[] }; error?: { code: string; message: string }; requestId: string };
const json = async (r: Response) => (await r.json()) as Json;
const noStore = (r: Response) => expect(r.headers.get("cache-control")).toBe("private, no-store");
const asCookie = (cookie?: string) => (requestHeaders.current = new Headers(cookie ? { cookie } : {}));
const emailOf = async (id: string) => (await database.pool.query<{ email: string }>(`SELECT email FROM "user" WHERE id=$1`, [id])).rows[0]!.email;
const count = async (table: string) => Number((await database.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n);

const createOrg = async (name: string) => {
  const r = await callRoute(orgsRoute.POST, "POST", "/api/v1/admin/organizations", { cookie: admin.cookie, body: { displayName: name, billingName: "SYNTHETIC Billing", billingContact: "billing@example.test" } });
  expect(r.status).toBe(201);
  return (await json(r)).data.id as string;
};
const invite = (org: string, email: string, role = "ADVERTISER_VIEWER", staff = admin) =>
  callRoute(inviteRoute.POST, "POST", `/api/v1/admin/organizations/${org}/invite`, { cookie: staff.cookie, body: { email, role } }, { id: org });
const accept = (user: TestStaff | undefined, token: string) => callRoute(acceptRoute.POST, "POST", "/api/v1/portal/invitations/accept", { cookie: user?.cookie, body: { token } });
const makeUser = async (opts: { verified?: boolean } = {}) => makeStaff(database, { asStaff: false, verified: opts.verified });

/** Invites a fresh non-staff user and accepts, returning the member. */
async function joinAs(org: string, role: string) {
  const u = await makeUser();
  const issued = await json(await invite(org, await emailOf(u.id), role));
  const res = await accept(u, issued.data.token as string);
  expect(res.status).toBe(200);
  return u;
}

beforeAll(async () => {
  database = await createMigratedDatabase();
  configureAppEnv(database);
  process.env.ENABLE_PILOT_PORTAL = "true";
  admin = await makeStaff(database);
  otherAdmin = await makeStaff(database);
  orgA = await createOrg("SYNTHETIC Org A");
  orgB = await createOrg("SYNTHETIC Org B");
});
afterAll(async () => {
  delete process.env.ENABLE_PILOT_PORTAL;
  await closeAppDb();
  await database.drop();
});

describe("staff organization API", () => {
  it("creates, lists and shows organizations with private no-store responses and an audit row", async () => {
    const list = await callRoute(orgsRoute.GET, "GET", "/api/v1/admin/organizations", { cookie: admin.cookie });
    expect(list.status).toBe(200);
    noStore(list);
    expect((await json(list)).data.items!.map((o) => o.id)).toEqual(expect.arrayContaining([orgA, orgB]));
    const show = await callRoute(orgRoute.GET, "GET", `/api/v1/admin/organizations/${orgA}`, { cookie: admin.cookie }, { id: orgA });
    expect(show.status).toBe(200);
    const audit = await database.pool.query(`SELECT metadata FROM audit_event WHERE entity_type='organization' AND entity_id=$1 AND action='ORGANIZATION_CREATED'`, [orgA]);
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows[0])).not.toMatch(/SYNTHETIC|billing/i);
  });

  it("rejects anonymous, unverified, ordinary-user and inactive staff callers on every route", async () => {
    const ordinary = await makeUser();
    const unverified = await makeStaff(database, { verified: false });
    const inactive = await makeStaff(database, { active: false });
    const before = await count("organization");
    for (const [who, status] of [[undefined, 401], [ordinary, 403], [unverified, 403], [inactive, 403]] as const) {
      const cookie = who?.cookie;
      const responses = [
        await callRoute(orgsRoute.GET, "GET", "/x", { cookie }),
        await callRoute(orgsRoute.POST, "POST", "/x", { cookie, body: { displayName: "SYNTHETIC denied" } }),
        await callRoute(orgRoute.GET, "GET", "/x", { cookie }, { id: orgA }),
        await callRoute(inviteRoute.POST, "POST", "/x", { cookie, body: { email: "a@example.test", role: "ADVERTISER_VIEWER" } }, { id: orgA }),
        await callRoute(revokeInvRoute.POST, "POST", "/x", { cookie, body: {} }, { id: orgA, invId: orgA }),
        await callRoute(revokeMemberRoute.POST, "POST", "/x", { cookie, body: { expectedVersion: 1 } }, { id: orgA, userId: "u" }),
      ];
      for (const r of responses) {
        expect(r.status).toBe(status);
        noStore(r);
      }
    }
    expect(await count("organization")).toBe(before);
  });

  it("enforces the trusted origin and validation", async () => {
    const r = await callRoute(orgsRoute.POST, "POST", "/x", { cookie: admin.cookie, origin: "https://evil.example", body: { displayName: "SYNTHETIC x" } });
    expect(r.status).toBe(403);
    const bad = await callRoute(orgsRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { displayName: "" } });
    expect(bad.status).toBe(422);
    const badInvite = await invite(orgA, "not-an-email");
    expect(badInvite.status).toBe(422);
    expect((await invite(orgA, "a@example.test", "ADMIN")).status).toBe(422);
  });

  it("returns 404 for unknown and malformed organization ids", async () => {
    for (const id of ["00000000-0000-4000-8000-000000000000", "nope"]) {
      expect((await callRoute(orgRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id })).status).toBe(404);
      expect((await invite(id, "a@example.test")).status).toBe(404);
    }
  });

  it("refuses invitations for a suspended organization", async () => {
    const id = await createOrg("SYNTHETIC Suspended");
    await database.pool.query(`UPDATE organization SET lifecycle='SUSPENDED' WHERE id=$1`, [id]);
    expect((await invite(id, "a@example.test")).status).toBe(422);
  });
});

describe("invitation lifecycle", () => {
  it("issues the token once, stores only a hash, and audits without email or token", async () => {
    const u = await makeUser();
    const email = await emailOf(u.id);
    const res = await invite(orgA, email.toUpperCase(), "ADVERTISER_ADMIN");
    expect(res.status).toBe(201);
    noStore(res);
    const { token, invitationId } = (await json(res)).data as { token: string; invitationId: string };
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = (await database.pool.query<{ nonce_hash: string; intended_verified_email: string; invited_by: string }>(`SELECT nonce_hash, intended_verified_email, invited_by FROM invitation WHERE id=$1`, [invitationId])).rows[0]!;
    expect(row.nonce_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.nonce_hash).not.toContain(token);
    expect(row.intended_verified_email).toBe(email);
    expect(row.invited_by).toBe(admin.id);

    const show = await json(await callRoute(orgRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: orgA }));
    const text = JSON.stringify(show);
    expect(text).not.toContain(token);
    expect(text).not.toContain(row.nonce_hash);

    const ok = await accept(u, token);
    expect(ok.status).toBe(200);
    expect((await json(ok)).data).toEqual({ organizationId: orgA, role: "ADVERTISER_ADMIN" });
    const members = await database.pool.query(`SELECT role, status FROM membership WHERE organization_id=$1 AND user_id=$2`, [orgA, u.id]);
    expect(members.rows).toEqual([{ role: "ADVERTISER_ADMIN", status: "ACTIVE" }]);

    const audits = (await database.pool.query<{ action: string; metadata: unknown; actor_id: string }>(`SELECT action, metadata, actor_id FROM audit_event WHERE entity_type IN ('invitation','membership')`)).rows;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["INVITATION_CREATED", "INVITATION_ACCEPTED"]));
    const dump = JSON.stringify(audits);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(row.nonce_hash);
    expect(dump.toLowerCase()).not.toContain("@example.test");
  });

  it("returns the same uniform failure for unknown, malformed, reused, expired, revoked and wrong-email tokens", async () => {
    const u = await makeUser();
    const email = await emailOf(u.id);
    const stranger = await makeUser();
    const failures: Response[] = [];

    failures.push(await accept(u, "A".repeat(43)));
    failures.push(await accept(u, "short"));

    const used = (await json(await invite(orgA, email))).data.token as string;
    expect((await accept(u, used)).status).toBe(200);
    failures.push(await accept(u, used));

    const expired = await json(await invite(orgA, email));
    await database.pool.query(`UPDATE invitation SET expires_at = created_at + interval '1 second' WHERE id=$1`, [expired.data.invitationId]);
    await new Promise((r) => setTimeout(r, 1100));
    failures.push(await accept(u, expired.data.token as string));

    const revoked = await json(await invite(orgA, email));
    const rev = await callRoute(revokeInvRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, { id: orgA, invId: revoked.data.invitationId as string });
    expect(rev.status).toBe(200);
    failures.push(await accept(u, revoked.data.token as string));

    const wrong = await json(await invite(orgA, email));
    failures.push(await accept(stranger, wrong.data.token as string));
    // The wrong user did not burn the invitation: the intended user can still accept it.
    expect((await accept(u, wrong.data.token as string)).status).toBe(200);

    const bodies = await Promise.all(failures.map(async (r) => ({ status: r.status, error: (await json(r)).error })));
    for (const b of bodies) expect(b).toEqual({ status: 404, error: { code: "INVITATION_INVALID", message: "This invitation is not valid." } });
  });

  it("requires a signed-in, verified user and lets staff accept only for their own verified email", async () => {
    const issued = (await json(await invite(orgA, "nobody-here@example.test"))).data.token as string;
    expect((await accept(undefined, issued)).status).toBe(401);
    const unverified = await makeUser({ verified: false });
    expect((await accept(unverified, issued)).status).toBe(403);
    const staffUser = await makeStaff(database);
    expect((await accept(staffUser, issued)).status).toBe(404);
    expect((await callRoute(acceptRoute.POST, "POST", "/x", { cookie: staffUser.cookie, origin: "https://evil.example", body: { token: issued } })).status).toBe(403);
    expect((await callRoute(acceptRoute.POST, "POST", "/x", { cookie: staffUser.cookie, rawBody: "{" })).status).toBe(400);
    // The token must not be accepted from the query string.
    expect((await callRoute(acceptRoute.POST, "POST", `/api/v1/portal/invitations/accept?token=${issued}`, { cookie: staffUser.cookie, body: {} })).status).toBe(404);
  });

  it("a concurrent double accept yields exactly one membership and one consumed invitation", async () => {
    const u = await makeUser();
    const org = await createOrg("SYNTHETIC Race");
    const issued = await json(await invite(org, await emailOf(u.id)));
    const token = issued.data.token as string;
    const results = await Promise.all(Array.from({ length: 6 }, () => accept(u, token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 404)).toHaveLength(5);
    expect(await database.pool.query(`SELECT 1 FROM membership WHERE organization_id=$1`, [org]).then((r) => r.rowCount)).toBe(1);
    const inv = (await database.pool.query(`SELECT consumed_by FROM invitation WHERE id=$1`, [issued.data.invitationId])).rows;
    expect(inv).toEqual([{ consumed_by: u.id }]);
    expect(await database.pool.query(`SELECT 1 FROM audit_event WHERE action='INVITATION_ACCEPTED' AND metadata->>'organizationId'=$1`, [org]).then((r) => r.rowCount)).toBe(1);
  });

  it("refuses to accept into a suspended organization and leaves the invitation unconsumed", async () => {
    const u = await makeUser();
    const org = await createOrg("SYNTHETIC Later Suspended");
    const issued = await json(await invite(org, await emailOf(u.id)));
    await database.pool.query(`UPDATE organization SET lifecycle='SUSPENDED' WHERE id=$1`, [org]);
    expect((await accept(u, issued.data.token as string)).status).toBe(404);
    expect((await database.pool.query(`SELECT consumed_at FROM invitation WHERE id=$1`, [issued.data.invitationId])).rows[0].consumed_at).toBeNull();
  });

  it("revoking an accepted or already revoked invitation fails", async () => {
    const u = await makeUser();
    const issued = await json(await invite(orgA, await emailOf(u.id)));
    await accept(u, issued.data.token as string);
    const path = { id: orgA, invId: issued.data.invitationId as string };
    expect((await callRoute(revokeInvRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, path)).status).toBe(422);
    const second = await json(await invite(orgA, "later@example.test"));
    const p2 = { id: orgA, invId: second.data.invitationId as string };
    expect((await callRoute(revokeInvRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, p2)).status).toBe(200);
    expect((await callRoute(revokeInvRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, p2)).status).toBe(422);
    // An invitation of another organization is not found under this one.
    expect((await callRoute(revokeInvRoute.POST, "POST", "/x", { cookie: admin.cookie, body: {} }, { id: orgB, invId: p2.invId })).status).toBe(404);
    const shown = (await json(await callRoute(orgRoute.GET, "GET", "/x", { cookie: admin.cookie }, { id: orgA }))).data as { invitations: { id: string; status: string }[] };
    expect(shown.invitations.find((i) => i.id === p2.invId)?.status).toBe("REVOKED");
  });

  it("reactivates a revoked membership deterministically when re-invited", async () => {
    const org = await createOrg("SYNTHETIC Reinvite");
    const u = await joinAs(org, "ADVERTISER_VIEWER");
    const rev = await callRoute(revokeMemberRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: 1 } }, { id: org, userId: u.id });
    expect(rev.status).toBe(200);
    // Revoking the only membership ended the user's sessions, so they sign in again.
    const fresh = { id: u.id, cookie: await createTestSessionCookie(database.db as never, { userId: u.id, secret: SECRET }, { APP_ENV: "test", NODE_ENV: "test" }) };
    const again = await json(await invite(org, await emailOf(u.id), "ADVERTISER_ADMIN"));
    expect((await accept(fresh, again.data.token as string)).status).toBe(200);
    const rows = (await database.pool.query(`SELECT role, status, version FROM membership WHERE organization_id=$1`, [org])).rows;
    expect(rows).toEqual([{ role: "ADVERTISER_ADMIN", status: "ACTIVE", version: 3 }]);
  });
});

describe("membership revocation", () => {
  it("checks versions, deletes sessions only when nothing else needs them, and audits", async () => {
    const org = await createOrg("SYNTHETIC Revoke");
    const solo = await joinAs(org, "ADVERTISER_VIEWER");
    const multi = await joinAs(org, "ADVERTISER_VIEWER");
    const other = await createOrg("SYNTHETIC Revoke Other");
    const inv = await json(await invite(other, await emailOf(multi.id)));
    await accept(multi, inv.data.token as string);
    const staffMember = await makeStaff(database);
    const sInv = await json(await invite(org, await emailOf(staffMember.id)));
    await accept(staffMember, sInv.data.token as string);

    const revoke = (u: string, v: number) => callRoute(revokeMemberRoute.POST, "POST", "/x", { cookie: admin.cookie, body: { expectedVersion: v } }, { id: org, userId: u });
    expect((await revoke(solo.id, 99)).status).toBe(409);
    expect((await revoke("missing-user", 1)).status).toBe(404);
    const ok = await revoke(solo.id, 1);
    expect(ok.status).toBe(200);
    expect((await json(ok)).data).toMatchObject({ version: 2, sessionsDeleted: 1 });
    expect((await revoke(solo.id, 2)).status).toBe(422);
    expect((await json(await revoke(multi.id, 1))).data).toMatchObject({ sessionsDeleted: 0 });
    expect((await json(await revoke(staffMember.id, 1))).data).toMatchObject({ sessionsDeleted: 0 });
    expect(await database.pool.query(`SELECT 1 FROM session WHERE user_id=$1`, [solo.id]).then((r) => r.rowCount)).toBe(0);
    expect(await database.pool.query(`SELECT 1 FROM session WHERE user_id=$1`, [multi.id]).then((r) => r.rowCount)).toBe(1);
    // The revoked member loses the organization on the very next request, but keeps the other one.
    asCookie(multi.cookie);
    await expect(requireMember(org)).rejects.toMatchObject({ status: 404 });
    await expect(requireMember(other)).resolves.toMatchObject({ organizationId: other });
    const audits = await database.pool.query(`SELECT metadata FROM audit_event WHERE action='MEMBERSHIP_REVOKED'`);
    expect(JSON.stringify(audits.rows).toLowerCase()).not.toContain("@");
  });

  it("another staff member cannot be impersonated: a non-staff caller cannot revoke", async () => {
    const org = await createOrg("SYNTHETIC Revoke Auth");
    const member = await joinAs(org, "ADVERTISER_ADMIN");
    const r = await callRoute(revokeMemberRoute.POST, "POST", "/x", { cookie: member.cookie, body: { expectedVersion: 1 } }, { id: org, userId: member.id });
    expect(r.status).toBe(403);
    expect(await database.pool.query(`SELECT status FROM membership WHERE user_id=$1`, [member.id]).then((x) => x.rows[0].status)).toBe("ACTIVE");
    void otherAdmin;
  });
});

describe("portal member access matrix", () => {
  it("denies anonymous, unverified and ordinary users, with 404 for non-members", async () => {
    const ordinary = await makeUser();
    asCookie();
    await expect(requireMember(orgA)).rejects.toMatchObject({ status: 401 });
    asCookie(ordinary.cookie);
    await expect(requireMember(orgA)).rejects.toMatchObject({ status: 404 });
    await expect(requireMember()).rejects.toBeInstanceOf(MemberAccessError);
    const member = await joinAs(orgA, "ADVERTISER_VIEWER");
    await unverify(database, member.id);
    asCookie(member.cookie);
    await expect(requireMember(orgA)).rejects.toMatchObject({ status: 403 });
  });

  it("staff is not automatically a member and a member is never staff", async () => {
    asCookie(admin.cookie);
    await expect(requireMember(orgA)).rejects.toMatchObject({ status: 404 });
    await expect(requireMember()).rejects.toMatchObject({ status: 404 });
    const member = await joinAs(orgA, "ADVERTISER_ADMIN");
    asCookie(member.cookie);
    await expect(requireMember(orgA)).resolves.toMatchObject({ role: "ADVERTISER_ADMIN", userId: member.id });
    await expect(requireStaff()).rejects.toBeInstanceOf(StaffAccessError);
    const res = await callRoute(orgsRoute.GET, "GET", "/x", { cookie: member.cookie });
    expect(res.status).toBe(403);
  });

  it("applies VIEWER and ADMIN capabilities", async () => {
    const org = await createOrg("SYNTHETIC Caps");
    const viewer = await joinAs(org, "ADVERTISER_VIEWER");
    const adminMember = await joinAs(org, "ADVERTISER_ADMIN");
    asCookie(viewer.cookie);
    await expect(requireMemberCapability("VIEW_BOOKINGS", org)).resolves.toBeTruthy();
    await expect(requireMemberCapability("UPLOAD_CREATIVE", org)).rejects.toBeInstanceOf(CapabilityDeniedError);
    asCookie(adminMember.cookie);
    await expect(requireMemberCapability("UPLOAD_CREATIVE", org)).resolves.toBeTruthy();
    await expect(requireMemberCapability("REQUEST_RENEWAL", org)).resolves.toBeTruthy();
  });

  it("rechecks revoked membership, suspended organization and expired sessions on every call", async () => {
    const org = await createOrg("SYNTHETIC Recheck");
    const m = await joinAs(org, "ADVERTISER_ADMIN");
    asCookie(m.cookie);
    await expect(requireMember(org)).resolves.toBeTruthy();
    await database.pool.query(`UPDATE organization SET lifecycle='SUSPENDED' WHERE id=$1`, [org]);
    await expect(requireMember(org)).rejects.toMatchObject({ status: 404 });
    await database.pool.query(`UPDATE organization SET lifecycle='ACTIVE' WHERE id=$1`, [org]);
    await expect(requireMember(org)).resolves.toBeTruthy();
    await database.pool.query(`UPDATE membership SET status='REVOKED' WHERE user_id=$1`, [m.id]);
    await expect(requireMember(org)).rejects.toMatchObject({ status: 404 });
    await database.pool.query(`UPDATE membership SET status='ACTIVE' WHERE user_id=$1`, [m.id]);
    await database.pool.query(`DELETE FROM session WHERE user_id=$1`, [m.id]);
    await expect(requireMember(org)).rejects.toMatchObject({ status: 401 });
  });

  it("returns 404 for a foreign organization and never reads another organization's rows", async () => {
    const fixtureB = await insertBookingFixture(database.pool);
    const fixtureA = await insertBookingFixture(database.pool);
    const user = await makeUser();
    await database.pool.query(`INSERT INTO membership (organization_id, user_id, role) VALUES ($1, $2, 'ADVERTISER_ADMIN')`, [fixtureA.orgId, user.id]);
    asCookie(user.cookie);
    await expect(requireMember(fixtureB.orgId)).rejects.toMatchObject({ status: 404 });
    await expect(requireMember("00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ status: 404 });
    await expect(requireMember("not-a-uuid")).rejects.toMatchObject({ status: 404 });
    const member = await requireMember(fixtureA.orgId);
    const db = getDb();
    expect((await getOwnOrganization(db, member))?.id).toBe(fixtureA.orgId);
    expect((await listOwnBookings(db, member)).map((b) => b.id)).toEqual([fixtureA.bookingId]);
    expect(await getOwnBooking(db, member, fixtureA.bookingId)).not.toBeNull();
    expect(await getOwnBooking(db, member, fixtureB.bookingId)).toBeNull();
    void getAuth;
  });
});
