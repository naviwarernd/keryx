import { describe, expect, it } from "vitest";
import { normalizeEmail, normalizePhone, parseLeadPayload } from "./schema";

const advertiser = {
  type: "ADVERTISER",
  name: "Test Applicant",
  organization: "Example Test Brand",
  email: "Test@Example.TEST ",
  interest: "SCREEN",
  area: "Adenta",
  privacyAcknowledged: true,
  privacyVersion: "v1",
  captchaToken: "TEST_ONLY",
};
const host = {
  type: "HOST",
  name: "Host Person",
  organization: "Example Venue",
  phone: "+233 24 000 0000",
  hostType: "BOTH",
  venueCategory: "Restaurant",
  area: "Osu",
  privacyAcknowledged: true,
  privacyVersion: "v1",
  captchaToken: "TEST_ONLY",
};

// Loose view of the parsed union so tests can read fields of either variant.
const ok = (input: unknown) => {
  const r = parseLeadPayload(input);
  if (!r.ok) throw new Error(JSON.stringify(r.fields));
  return r.data as Record<string, unknown> & typeof r.data;
};
const fields = (input: unknown) => {
  const r = parseLeadPayload(input);
  if (r.ok) throw new Error("expected failure");
  return r.fields;
};

describe("normalizers", () => {
  it("lowercases and trims email", () => expect(normalizeEmail("  A@B.Co ")).toBe("a@b.co"));
  it.each([
    ["+233 24 000 0000", "+233240000000"],
    ["(+233) 24-000-0000", "+233240000000"],
    ["0240000000", "+233240000000"],
    ["00233240000000", "+233240000000"],
    ["+14155550123", "+14155550123"],
  ])("normalizes %s", (input, expected) => expect(normalizePhone(input)).toBe(expected));
  it.each(["12345", "+0123456789", "abc", "+233", "+1234567890123456"])("rejects %s", (input) => expect(normalizePhone(input)).toBeUndefined());
});

describe("advertiser payload", () => {
  it("accepts the documented example and normalizes", () => {
    const data = ok(advertiser);
    expect(data.email).toBe("test@example.test");
    expect(data.marketingOptIn).toBe(false);
  });
  it("accepts phone only", () => {
    const rest: Record<string, unknown> = { ...advertiser };
    delete rest.email;
    expect(ok({ ...rest, phone: "024 000 0000" })).toMatchObject({ phone: "+233240000000" });
  });
  it("requires email or phone", () => {
    const rest: Record<string, unknown> = { ...advertiser };
    delete rest.email;
    expect(fields(rest).email).toBe("Provide email or phone");
  });
  it("rejects blank email as missing", () => {
    expect(fields({ ...advertiser, email: "   " }).email).toBe("Provide email or phone");
  });
  it("validates name and organisation lengths", () => {
    expect(fields({ ...advertiser, name: "A" }).name).toMatch(/at least 2/);
    expect(fields({ ...advertiser, name: "A".repeat(101) }).name).toMatch(/at most 100/);
    expect(fields({ ...advertiser, organization: "B" }).organization).toMatch(/at least 2/);
    expect(fields({ ...advertiser, organization: "B".repeat(121) }).organization).toMatch(/at most 120/);
  });
  it("rejects control characters in single-line fields", () => {
    expect(fields({ ...advertiser, name: "Ab\u0000c" }).name).toMatch(/invalid characters/);
    expect(fields({ ...advertiser, organization: "Ab\nc" }).organization).toMatch(/invalid characters/);
    expect(fields({ ...advertiser, area: "Ad\tenta" }).area).toMatch(/invalid characters/);
    expect(fields({ ...advertiser, brief: "bad\u0007bell" }).brief).toMatch(/invalid characters/);
  });
  it("allows line breaks in the brief and caps it at 1500", () => {
    expect(ok({ ...advertiser, brief: "line one\r\nline two" }).brief).toBe("line one\nline two");
    expect(ok({ ...advertiser, brief: "x".repeat(1500) }).brief).toHaveLength(1500);
    expect(fields({ ...advertiser, brief: "x".repeat(1501) }).brief).toMatch(/at most 1500/);
  });
  it("requires a valid interest", () => {
    expect(fields({ ...advertiser, interest: "TV" }).interest).toBeDefined();
    expect(fields({ ...advertiser, interest: undefined }).interest).toBeDefined();
    for (const interest of ["WALL", "SCREEN", "BOTH", "UNSURE"]) expect(ok({ ...advertiser, interest }).interest).toBe(interest);
  });
  it("requires area or placementId", () => {
    const rest: Record<string, unknown> = { ...advertiser };
    delete rest.area;
    expect(fields(rest).area).toBeDefined();
    expect(ok({ ...rest, placementId: "5b3f8f0e-8c6a-4a52-9d0a-0a2d1c2f9b11" }).placementId).toBeDefined();
    expect(fields({ ...rest, placementId: "nope" }).placementId).toBeDefined();
  });
  it("requires paired dates with end after start", () => {
    expect(fields({ ...advertiser, preferredStart: "2027-02-01" }).preferredEndExclusive).toMatch(/both dates/);
    expect(fields({ ...advertiser, preferredEndExclusive: "2027-02-01" }).preferredStart).toMatch(/both dates/);
    expect(fields({ ...advertiser, preferredStart: "2027-02-01", preferredEndExclusive: "2027-02-01" }).preferredEndExclusive).toMatch(/after/);
    expect(fields({ ...advertiser, preferredStart: "2027-02-02", preferredEndExclusive: "2027-02-01" }).preferredEndExclusive).toMatch(/after/);
    expect(fields({ ...advertiser, preferredStart: "2027-02-30", preferredEndExclusive: "2027-03-01" }).preferredStart).toMatch(/real calendar/);
    expect(ok({ ...advertiser, preferredStart: "2027-02-01", preferredEndExclusive: "2027-03-01" }).preferredEndExclusive).toBe("2027-03-01");
  });
  it("keeps the provisional budget enum", () => {
    expect(ok({ ...advertiser, budgetRange: "UNSURE" }).budgetRange).toBe("UNSURE");
    expect(fields({ ...advertiser, budgetRange: "HUGE" }).budgetRange).toBeDefined();
  });
  it("requires privacy acknowledgement and a known version", () => {
    expect(fields({ ...advertiser, privacyAcknowledged: false }).privacyAcknowledged).toBeDefined();
    expect(fields({ ...advertiser, privacyAcknowledged: undefined }).privacyAcknowledged).toBeDefined();
    expect(fields({ ...advertiser, privacyVersion: "v0" }).privacyVersion).toMatch(/changed/);
  });
  it("defaults marketing opt-in to false and keeps it separate", () => {
    expect(ok({ ...advertiser, marketingOptIn: true }).marketingOptIn).toBe(true);
    expect(fields({ ...advertiser, marketingOptIn: "yes" }).marketingOptIn).toBeDefined();
  });
  it("checks channel against the contact method given", () => {
    expect(fields({ ...advertiser, channel: "PHONE" }).channel).toBeDefined();
    expect(fields({ ...advertiser, channel: "WHATSAPP" }).channel).toBeDefined();
    expect(ok({ ...advertiser, channel: "EMAIL" }).channel).toBe("EMAIL");
  });
  it("drops invalid UTM values instead of rejecting", () => {
    const data = ok({ ...advertiser, utm: { source: "newsletter", medium: "<script>", campaign: "x".repeat(200) } });
    expect(data.utm).toEqual({ source: "newsletter" });
  });
  it("requires a captcha token", () => {
    expect(fields({ ...advertiser, captchaToken: "" }).captchaToken).toBeDefined();
  });
  it("rejects an unknown type and non-objects", () => {
    expect(fields({ ...advertiser, type: "OTHER" })).toBeDefined();
    expect(parseLeadPayload("x").ok).toBe(false);
    expect(parseLeadPayload(null).ok).toBe(false);
  });
});

describe("host payload", () => {
  it("accepts a host", () => {
    expect(ok(host)).toMatchObject({ type: "HOST", phone: "+233240000000", hostType: "BOTH" });
  });
  it("requires host type, venue category and area", () => {
    expect(fields({ ...host, hostType: "OWNER" }).hostType).toBeDefined();
    expect(fields({ ...host, venueCategory: "" }).venueCategory).toBeDefined();
    expect(fields({ ...host, area: "" }).area).toBeDefined();
  });
  it("accepts optional authority only from the known values", () => {
    expect(ok({ ...host, authority: "UNSURE" })).toMatchObject({ authority: "UNSURE" });
    expect(fields({ ...host, authority: "MAYBE" }).authority).toBeDefined();
  });
});
