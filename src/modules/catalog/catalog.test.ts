import { describe, expect, it } from "vitest";
import { toPublicDto } from "@/lib/catalog";
import { isExpired, parseAccraDate, toAccraDate } from "./dates";
import { evaluatePublishReadiness, type PlacementSpecs, type ReadinessSnapshot } from "./readiness";
import { isValidPhotoRef, placementCreateSchema, placementUpdateSchema, readinessUpsertSchema, settingsUpdateSchema, siteCreateSchema } from "./schema";
import { REQUIRED_REQUIREMENTS } from "./constants";

const now = new Date("2030-06-01T12:00:00Z");
const wall: PlacementSpecs = { format: "WALL", publicSlug: "w", publicTitle: "T", photoAssetRef: "placements/a.jpg", widthMm: 3000, heightMm: 2000, resolutionWidthPx: null, resolutionHeightPx: null, orientation: null, operatingHoursSpec: null, capacity: 1 };
const site = { publicTitle: "S", area: "A", city: "C", state: "DRAFT" as const };
const rec = (requirementType: ReadinessSnapshot["requirementType"], o: Partial<ReadinessSnapshot> = {}): ReadinessSnapshot => ({
  placementId: null,
  requirementType,
  status: "VERIFIED",
  validUntil: new Date("2031-01-01T23:59:59.999Z"),
  noExpiry: false,
  notRequiredReason: null,
  ...o,
});
const all = () => REQUIRED_REQUIREMENTS.map((r) => rec(r));
const run = (records: ReadinessSnapshot[], placement = wall, photoExists = true) => evaluatePublishReadiness({ site, placement, placementId: "p1", records, photoExists, now });

describe("Accra dates", () => {
  it("is valid through the end of the chosen day, and rejects impossible dates", () => {
    const d = parseAccraDate("2030-06-01")!;
    expect(d.toISOString()).toBe("2030-06-01T23:59:59.999Z");
    expect(isExpired(d, new Date("2030-06-01T23:59:59.998Z"))).toBe(false);
    expect(isExpired(d, new Date("2030-06-02T00:00:00.000Z"))).toBe(true);
    expect(toAccraDate(d)).toBe("2030-06-01");
    expect(parseAccraDate("2030-02-30")).toBeNull();
    expect(parseAccraDate("06/01/2030")).toBeNull();
  });
});

describe("evaluatePublishReadiness", () => {
  it("passes with every requirement verified and reports the earliest expiry", () => {
    const records = all();
    records[0] = rec("RIGHTS", { validUntil: new Date("2030-09-01T23:59:59.999Z") });
    const r = run(records);
    expect(r.missing).toEqual([]);
    expect(r.validUntil?.toISOString()).toBe("2030-09-01T23:59:59.999Z");
  });
  it("lists every unrecorded requirement and never defaults", () => {
    expect(run([]).missing.map((m) => m.code)).toEqual(REQUIRED_REQUIREMENTS.map((r) => `readiness.${r}`));
  });
  it("flags expired and pending records", () => {
    const records = all().map((r) => (r.requirementType === "SAFETY" ? { ...r, validUntil: new Date("2030-05-01T00:00:00Z") } : r.requirementType === "RIGHTS" ? { ...r, status: "PENDING" as const } : r));
    expect(run(records).missing.map((m) => m.code).sort()).toEqual(["readiness.RIGHTS", "readiness.SAFETY"]);
  });
  it("accepts NOT_REQUIRED only with a reason and no_expiry only when explicit", () => {
    const records = all().map((r) => (r.requirementType === "INSURANCE" ? rec("INSURANCE", { status: "NOT_REQUIRED", notRequiredReason: "Wall owner holds cover", validUntil: null }) : r.requirementType === "RIGHTS" ? rec("RIGHTS", { validUntil: null, noExpiry: true }) : r));
    expect(run(records).missing).toEqual([]);
    expect(run(records.map((r) => (r.requirementType === "INSURANCE" ? { ...r, notRequiredReason: " " } : r))).missing.map((m) => m.code)).toEqual(["readiness.INSURANCE"]);
    expect(run(records.map((r) => (r.requirementType === "RIGHTS" ? { ...r, noExpiry: false } : r))).missing.map((m) => m.code)).toEqual(["readiness.RIGHTS"]);
  });
  it("lets a placement record override a site record and blocks on pending extras", () => {
    const records = [...all(), rec("RIGHTS", { placementId: "p1", status: "REVOKED" }), rec("OTHER", { status: "PENDING" })];
    expect(run(records).missing.map((m) => m.code)).toEqual(["readiness.RIGHTS", "readiness.OTHER"]);
  });
  it("requires specs, a photo that exists, and a usable site", () => {
    expect(run(all(), { ...wall, widthMm: null }).missing.map((m) => m.code)).toContain("specs");
    expect(run(all(), { ...wall, photoAssetRef: null }).missing.map((m) => m.code)).toContain("photo");
    expect(run(all(), wall, false).missing.map((m) => m.code)).toContain("photo");
    const screen: PlacementSpecs = { ...wall, format: "SCREEN", widthMm: null, heightMm: null, resolutionWidthPx: 1920, resolutionHeightPx: 1080, orientation: "LANDSCAPE", operatingHoursSpec: null, capacity: 2 };
    expect(run(all(), screen).missing.map((m) => m.message)).toEqual(["Add the operating hours"]);
    expect(evaluatePublishReadiness({ site: { ...site, state: "ARCHIVED" }, placement: wall, placementId: "p1", records: all(), photoExists: true, now }).missing[0]?.code).toBe("site");
  });
});

describe("schemas", () => {
  it("validates photo references as safe paths under public/", () => {
    expect(isValidPhotoRef("placements/wall-1.jpg")).toBe(true);
    for (const bad of ["https://x.test/a.jpg", "//x/a.jpg", "../placements/a.jpg", "placements/../a.jpg", "placements/a.svg", "/placements/a.jpg", "placements/A.jpg", "other/a.jpg", "placements/a.jpg?x=1"]) expect(isValidPhotoRef(bad), bad).toBe(false);
  });
  it("enforces format specific fields and never invents capacity", () => {
    const base = { publicSlug: "a-wall", publicTitle: "T" };
    expect(placementCreateSchema.safeParse({ ...base, format: "WALL", widthMm: 3000, heightMm: 2000 }).success).toBe(true);
    expect(placementCreateSchema.safeParse({ ...base, format: "WALL", capacity: 2 }).success).toBe(false);
    expect(placementCreateSchema.safeParse({ ...base, format: "WALL", resolutionWidthPx: 100 }).success).toBe(false);
    expect(placementCreateSchema.safeParse({ ...base, format: "SCREEN", resolutionWidthPx: 1920, resolutionHeightPx: 1080 }).success).toBe(false);
    expect(placementCreateSchema.safeParse({ ...base, format: "SCREEN", capacity: 3, orientation: "PORTRAIT", operatingHoursSpec: { summary: "As confirmed by host" } }).success).toBe(true);
    expect(placementCreateSchema.safeParse({ ...base, format: "SCREEN", capacity: 3, widthMm: 5 }).success).toBe(false);
    expect(placementCreateSchema.safeParse({ ...base, format: "WALL", pricePublishApproved: true }).success).toBe(false);
  });
  it("is strict about unknown keys and requires a change", () => {
    expect(placementUpdateSchema.safeParse({ expectedVersion: 1, state: "READY" }).success).toBe(false);
    expect(placementUpdateSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(siteCreateSchema.safeParse({ internalName: "i", publicTitle: "t", slug: "s1", typeContext: "c", area: "a", city: "c", latitude: 5 }).success).toBe(false);
  });
  it("requires an explicit expiry choice and NOT_REQUIRED reason", () => {
    const base = { requirementType: "RIGHTS" };
    expect(readinessUpsertSchema.safeParse({ ...base, status: "VERIFIED" }).success).toBe(false);
    expect(readinessUpsertSchema.safeParse({ ...base, status: "VERIFIED", validUntil: "2030-12-31", noExpiry: true }).success).toBe(false);
    expect(readinessUpsertSchema.safeParse({ ...base, status: "VERIFIED", noExpiry: true }).success).toBe(true);
    expect(readinessUpsertSchema.safeParse({ ...base, status: "VERIFIED", validUntil: "2030-12-31" }).success).toBe(true);
    expect(readinessUpsertSchema.safeParse({ ...base, status: "NOT_REQUIRED" }).success).toBe(false);
    expect(readinessUpsertSchema.safeParse({ ...base, status: "NOT_REQUIRED", notRequiredReason: "n/a on owned wall" }).success).toBe(true);
  });
  it("accepts only public settings keys", () => {
    expect(settingsUpdateSchema.safeParse({ expectedVersion: 1, allowPriceDisplay: true }).success).toBe(true);
    expect(settingsUpdateSchema.safeParse({ expectedVersion: 1, smtpPassword: "x" }).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({ expectedVersion: 1, contactWhatsapp: "0551234567" }).success).toBe(false);
  });
});

describe("toPublicDto", () => {
  const row = { id: "i", slug: "s", format: "WALL" as const, title: "T", summary: null, area: "A", city: "C", publicAddress: null, photoAssetRef: "placements/a.jpg", widthMm: 3000, heightMm: 2000, resolutionWidthPx: null, resolutionHeightPx: null, orientation: null, operatingHoursSpec: null, capacity: 1, creativeSpecPublic: null, pricePesewas: 150000, pricePublishApproved: true };
  it("hides price unless both approval and the global setting allow it", () => {
    expect(toPublicDto(row, false).indicativePrice).toBeNull();
    expect(toPublicDto({ ...row, pricePublishApproved: false }, true).indicativePrice).toBeNull();
    expect(toPublicDto(row, true).indicativePrice).toEqual({ pesewas: 150000, currency: "GHS" });
  });
  it("projects only public fields", () => {
    const dto = toPublicDto({ ...row, privateAddress: "SECRET", internalName: "SECRET" } as never, false);
    expect(JSON.stringify(dto)).not.toContain("SECRET");
    expect(dto.photoUrl).toBe("/placements/a.jpg");
    expect(dto.dimensions).toEqual({ widthMm: 3000, heightMm: 2000 });
  });
});
