import { describe, expect, it } from "vitest";
import { can, evaluateMemberAccess, memberDenialStatus, MEMBER_CAPABILITIES, type MemberAccessFacts } from "./membership-policy";
import { evaluateStaffAccess } from "./policy";

const now = new Date("2031-01-01T00:00:00Z");
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const base = (over: Partial<MemberAccessFacts> = {}): MemberAccessFacts => ({
  session: { userId: "u1", expiresAt: new Date(now.getTime() + 60_000) },
  user: { id: "u1", email: "a@example.test", emailVerified: true },
  memberships: [{ membershipId: "m1", organizationId: ORG_A, role: "ADVERTISER_VIEWER", status: "ACTIVE", organizationLifecycle: "ACTIVE" }],
  now,
  ...over,
});

describe("evaluateMemberAccess", () => {
  it("allows an active member of an active organization", () => {
    expect(evaluateMemberAccess(base())).toMatchObject({ allowed: true, member: { userId: "u1", organizationId: ORG_A, role: "ADVERTISER_VIEWER" } });
    expect(evaluateMemberAccess(base({ requestedOrganizationId: ORG_A }))).toMatchObject({ allowed: true });
  });
  it.each([
    ["no session", { session: null }, "NO_SESSION"],
    ["expired session", { session: { userId: "u1", expiresAt: now } }, "SESSION_EXPIRED"],
    ["missing user", { user: null }, "USER_MISSING"],
    ["different user", { user: { id: "u2", email: "x@example.test", emailVerified: true } }, "USER_MISSING"],
    ["unverified email", { user: { id: "u1", email: "a@example.test", emailVerified: false } }, "EMAIL_UNVERIFIED"],
    ["no membership", { memberships: [] }, "NOT_FOUND"],
    ["foreign organization", { requestedOrganizationId: ORG_B }, "NOT_FOUND"],
    ["revoked membership", { memberships: [{ membershipId: "m1", organizationId: ORG_A, role: "ADVERTISER_ADMIN", status: "REVOKED", organizationLifecycle: "ACTIVE" }] }, "NOT_FOUND"],
    ["suspended organization", { memberships: [{ membershipId: "m1", organizationId: ORG_A, role: "ADVERTISER_ADMIN", status: "ACTIVE", organizationLifecycle: "SUSPENDED" }] }, "NOT_FOUND"],
    ["unknown role", { memberships: [{ membershipId: "m1", organizationId: ORG_A, role: "ADMIN", status: "ACTIVE", organizationLifecycle: "ACTIVE" }] }, "NOT_FOUND"],
  ] as const)("denies %s", (_name, over, reason) => {
    expect(evaluateMemberAccess(base(over as Partial<MemberAccessFacts>))).toEqual({ allowed: false, reason });
  });
  it("selects the requested organization among several, otherwise the lowest id", () => {
    const memberships = [
      { membershipId: "m2", organizationId: ORG_B, role: "ADVERTISER_ADMIN", status: "ACTIVE", organizationLifecycle: "ACTIVE" },
      { membershipId: "m1", organizationId: ORG_A, role: "ADVERTISER_VIEWER", status: "ACTIVE", organizationLifecycle: "ACTIVE" },
    ];
    expect(evaluateMemberAccess(base({ memberships }))).toMatchObject({ member: { organizationId: ORG_A } });
    expect(evaluateMemberAccess(base({ memberships, requestedOrganizationId: ORG_B }))).toMatchObject({ member: { organizationId: ORG_B, role: "ADVERTISER_ADMIN" } });
  });
  it("maps denials to 401, 403 and a uniform 404", () => {
    expect(memberDenialStatus("NO_SESSION")).toBe(401);
    expect(memberDenialStatus("SESSION_EXPIRED")).toBe(401);
    expect(memberDenialStatus("EMAIL_UNVERIFIED")).toBe(403);
    expect(memberDenialStatus("NOT_FOUND")).toBe(404);
  });
  it("keeps staff and member policies separate in both directions", () => {
    const session = { userId: "u1", expiresAt: new Date(now.getTime() + 60_000) };
    const user = { id: "u1", email: "a@example.test", name: "n", emailVerified: true };
    // A member who is not staff is not allowed as staff.
    expect(evaluateStaffAccess({ session, user, staff: null, now })).toEqual({ allowed: false, reason: "NOT_STAFF" });
    // An active staff user without a membership is not a member.
    expect(evaluateStaffAccess({ session, user, staff: { userId: "u1", role: "ADMIN", active: true }, now })).toMatchObject({ allowed: true });
    expect(evaluateMemberAccess(base({ memberships: [] }))).toEqual({ allowed: false, reason: "NOT_FOUND" });
  });
});

describe("capabilities", () => {
  it("lets ADMIN do everything and VIEWER only read", () => {
    for (const c of MEMBER_CAPABILITIES) expect(can("ADVERTISER_ADMIN", c)).toBe(true);
    expect(can("ADVERTISER_VIEWER", "VIEW_ORGANIZATION")).toBe(true);
    expect(can("ADVERTISER_VIEWER", "VIEW_BOOKINGS")).toBe(true);
    expect(can("ADVERTISER_VIEWER", "UPLOAD_CREATIVE")).toBe(false);
    expect(can("ADVERTISER_VIEWER", "REQUEST_RENEWAL")).toBe(false);
  });
  it("denies unknown roles", () => {
    for (const c of MEMBER_CAPABILITIES) expect(can("ADMIN", c)).toBe(false);
  });
});
