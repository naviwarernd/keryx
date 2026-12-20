import { describe, expect, it } from "vitest";
import { denialStatus, evaluateStaffAccess, type StaffAccessFacts } from "./policy";

const now = new Date("2026-01-01T00:00:00Z");
const ok = (): StaffAccessFacts => ({
  session: { userId: "u1", expiresAt: new Date("2026-01-02T00:00:00Z") },
  user: { id: "u1", email: "a@example.test", name: "A", emailVerified: true },
  staff: { userId: "u1", role: "ADMIN", active: true },
  now,
});

describe("evaluateStaffAccess", () => {
  it("allows an active ADMIN with a verified email", () => {
    expect(evaluateStaffAccess(ok())).toEqual({ allowed: true, userId: "u1", email: "a@example.test", name: "A", role: "ADMIN" });
  });
  it.each([
    ["NO_SESSION", (f: StaffAccessFacts) => ({ ...f, session: null })],
    ["SESSION_EXPIRED", (f: StaffAccessFacts) => ({ ...f, session: { userId: "u1", expiresAt: now } })],
    ["USER_MISSING", (f: StaffAccessFacts) => ({ ...f, user: null })],
    ["USER_MISSING", (f: StaffAccessFacts) => ({ ...f, user: { ...f.user!, id: "other" } })],
    ["EMAIL_UNVERIFIED", (f: StaffAccessFacts) => ({ ...f, user: { ...f.user!, emailVerified: false } })],
    ["NOT_STAFF", (f: StaffAccessFacts) => ({ ...f, staff: null })],
    ["NOT_STAFF", (f: StaffAccessFacts) => ({ ...f, staff: { ...f.staff!, userId: "other" } })],
    ["STAFF_INACTIVE", (f: StaffAccessFacts) => ({ ...f, staff: { ...f.staff!, active: false } })],
    ["ROLE_NOT_ALLOWED", (f: StaffAccessFacts) => ({ ...f, staff: { ...f.staff!, role: "OPERATOR" } })],
  ])("denies with %s", (reason, mutate) => {
    expect(evaluateStaffAccess(mutate(ok()))).toEqual({ allowed: false, reason });
  });
  it("grants nothing based on email domain", () => {
    const facts = ok();
    facts.staff = null;
    facts.user = { ...facts.user!, email: "owner@keryx.example" };
    expect(evaluateStaffAccess(facts)).toEqual({ allowed: false, reason: "NOT_STAFF" });
  });
  it("maps denials to 401 or 403", () => {
    expect(denialStatus("NO_SESSION")).toBe(401);
    expect(denialStatus("SESSION_EXPIRED")).toBe(401);
    expect(denialStatus("NOT_STAFF")).toBe(403);
  });
});
