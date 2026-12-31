import { describe, expect, it } from "vitest";
import {
  blockerTarget,
  buildTimeline,
  derivePaymentLabel,
  deriveStatusLabel,
  renewalEligibility,
  toBookingDetailDto,
  toBookingSummaryDto,
  toCreativeVersionDto,
  toInvoiceDto,
  toPlacementDto,
  toPortalBlockers,
  type DetailFacts,
} from "./derive";
import { parseRenewalPayload } from "./schema";
import {
  FORBIDDEN_PORTAL_KEYS,
  PORTAL_BOOKING_DETAIL_KEYS,
  PORTAL_BOOKING_SUMMARY_KEYS,
  PORTAL_CREATIVE_VERSION_KEYS,
  PORTAL_INVOICE_KEYS,
  PORTAL_PLACEMENT_KEYS,
} from "./types";

const SENTINEL = "SENTINEL-INTERNAL-VALUE";
const at = (iso: string) => new Date(iso);

describe("status label", () => {
  it("maps authoritative booking states", () => {
    expect(deriveStatusLabel({ status: "CANCELLED", creativeApproved: true, paymentStatus: "PAID" })).toBe("Cancelled");
    expect(deriveStatusLabel({ status: "COMPLETED", creativeApproved: false, paymentStatus: null })).toBe("Completed");
    expect(deriveStatusLabel({ status: "LIVE", creativeApproved: false, paymentStatus: "UNPAID" })).toBe("Live");
    expect(deriveStatusLabel({ status: "SCHEDULED", creativeApproved: true, paymentStatus: "PAID" })).toBe("Scheduled");
  });
  it("CONFIRMED: creative first, then payment, then plain Confirmed", () => {
    expect(deriveStatusLabel({ status: "CONFIRMED", creativeApproved: false, paymentStatus: "PAID" })).toBe("Awaiting creative");
    expect(deriveStatusLabel({ status: "CONFIRMED", creativeApproved: false, paymentStatus: "UNPAID" })).toBe("Awaiting creative");
    for (const p of ["UNPAID", "PARTIAL", "REFUNDED", null] as const) expect(deriveStatusLabel({ status: "CONFIRMED", creativeApproved: true, paymentStatus: p })).toBe("Payment pending");
    expect(deriveStatusLabel({ status: "CONFIRMED", creativeApproved: true, paymentStatus: "PAID" })).toBe("Confirmed");
  });
  it("payment label follows the derived status only", () => {
    expect([null, "UNPAID", "PARTIAL", "PAID", "REFUNDED"].map((s) => derivePaymentLabel(s as never))).toEqual(["Invoice pending", "Payment pending", "Partly paid", "Paid", "Refunded"]);
  });
});

describe("blockers in advertiser wording", () => {
  it("shows concurrent blockers separately, deduplicated, without internals", () => {
    const out = toPortalBlockers(["INVOICE_VOID", "INVOICE_MISSING", "PAYMENT_NOT_PAID", "CREATIVE_NOT_APPROVED", "PLACEMENT_NOT_ELIGIBLE", "OPEN_INCIDENT", "SCHEDULE_NOT_RECORDED", "END_DATE_PASSED", "REPORT_EVIDENCE_NOT_APPROVED"], "CONFIRMED");
    expect(out.map((b) => b.message)).toEqual(["Waiting for your invoice", "Waiting for payment verification", "Creative approval needed", "Placement temporarily unavailable", "Under review", "Waiting for schedule confirmation"]);
  });
  it("an incident on a live campaign reads Temporarily paused", () => {
    expect(toPortalBlockers(["OPEN_INCIDENT"], "LIVE")).toEqual([{ code: "PAUSED", message: "Temporarily paused" }]);
  });
  it("only CONFIRMED and SCHEDULED look ahead", () => {
    expect([blockerTarget("CONFIRMED"), blockerTarget("SCHEDULED"), blockerTarget("LIVE"), blockerTarget("COMPLETED"), blockerTarget("CANCELLED")]).toEqual(["SCHEDULED", "LIVE", null, null, null]);
  });
});

describe("timeline", () => {
  const base = { quoteAcceptedAt: null, confirmedAt: at("2031-01-01T10:00:00Z"), paymentVerifiedAt: null, creativeApprovedAt: null, scheduledAt: null, liveAt: null, completedAt: null, cancelledAt: null };
  it("contains only milestones with a recorded timestamp", () => {
    expect(buildTimeline(base)).toEqual([{ key: "BOOKING_CONFIRMED", label: "Booking confirmed", at: "2031-01-01T10:00:00.000Z" }]);
  });
  it("orders by time and keeps lifecycle order on ties", () => {
    const t = at("2031-01-02T00:00:00Z");
    const out = buildTimeline({ ...base, quoteAcceptedAt: at("2030-12-30T00:00:00Z"), paymentVerifiedAt: t, creativeApprovedAt: t, scheduledAt: at("2031-01-01T11:00:00Z") });
    expect(out.map((e) => e.key)).toEqual(["QUOTE_ACCEPTED", "BOOKING_CONFIRMED", "SCHEDULED", "PAYMENT_VERIFIED", "CREATIVE_APPROVED"]);
  });
  it("ignores invalid dates", () => {
    expect(buildTimeline({ ...base, liveAt: new Date("nope") }).map((e) => e.key)).toEqual(["BOOKING_CONFIRMED"]);
  });
});

describe("renewal eligibility", () => {
  it("needs an admin and a live or completed booking", () => {
    expect(renewalEligibility("LIVE", "ADVERTISER_ADMIN")).toEqual({ eligible: true, reason: "OK" });
    expect(renewalEligibility("COMPLETED", "ADVERTISER_ADMIN").eligible).toBe(true);
    for (const s of ["CONFIRMED", "SCHEDULED", "CANCELLED"]) expect(renewalEligibility(s, "ADVERTISER_ADMIN")).toEqual({ eligible: false, reason: "STATUS" });
    expect(renewalEligibility("LIVE", "ADVERTISER_VIEWER")).toEqual({ eligible: false, reason: "ROLE" });
  });
});

describe("renewal payload", () => {
  const facts = { name: "Ama Mensah", organization: "SYNTHETIC Org", email: "Ama@Example.test", area: "Osu", placementId: null };
  it("reuses the lead normalisation and requires the privacy acknowledgement", () => {
    const ok = parseRenewalPayload({ privacyAcknowledged: true, brief: "  Renew\r\nplease  ", preferredStart: "2031-02-01", preferredEndExclusive: "2031-02-08" }, facts);
    expect(ok.ok && ok.data.type === "ADVERTISER" && ok.data.email).toBe("ama@example.test");
    expect(ok.ok && ok.data.brief).toBe("Renew\nplease");
    expect(parseRenewalPayload({}, facts)).toMatchObject({ ok: false, fields: { privacyAcknowledged: expect.any(String) } });
    expect(parseRenewalPayload({ privacyAcknowledged: true, preferredStart: "2031-02-01" }, facts).ok).toBe(false);
  });
  it("refuses unknown and server-owned fields", () => {
    const r = parseRenewalPayload({ privacyAcknowledged: true, email: "x@y.test", organization: "Other", state: "WON" }, facts);
    expect(r).toMatchObject({ ok: false, fields: { email: expect.any(String), organization: expect.any(String), state: expect.any(String) } });
    expect(parseRenewalPayload([], facts).ok).toBe(false);
  });
});

// ---------------------------------------------------------------- DTO allowlists

const walk = (value: unknown, path = ""): string[] => {
  if (Array.isArray(value)) return value.flatMap((v) => walk(v, path));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => [`${path}${k}`, ...walk(v, `${path}${k}.`)]);
  return [];
};

/** Facts carrying sentinel values in every column a portal DTO must never show, on top of the fields it may show. */
const polluted = <T extends object>(o: T): T => ({ ...o, ...Object.fromEntries(FORBIDDEN_PORTAL_KEYS.map((k) => [k, SENTINEL])) });

const placement = polluted({ title: "Wall A", area: "Osu", format: "WALL" as const, startDate: "2031-01-01", endDate: "2031-01-08", quantity: 1, widthMm: 3000, heightMm: 2000, resolutionWidthPx: null, resolutionHeightPx: null, orientation: null, creativeSpec: "PNG", unitRatePesewas: 1000, mediaPesewas: 1000, productionPesewas: 0, discountPesewas: 0, taxPesewas: 0, amountPesewas: 1000 });
const invoice = polluted({ reference: "INV-ABCD2345", currency: "GHS", subtotalPesewas: 1000, taxPesewas: 0, totalPesewas: 1000, issuedAt: at("2031-01-01T00:00:00Z"), paymentStatus: "PAID" as const, netPesewas: 1000, outstandingPesewas: 0 });
const version = polluted({ id: "v1", versionNo: 1, status: "REJECTED", createdAt: at("2031-01-01T00:00:00Z"), mime: "image/png", widthPx: 10, heightPx: 10, decisionAt: at("2031-01-02T00:00:00Z"), rejectionReason: "Wrong size", fileAssetId: "a1", assetStatus: "VERIFIED" });
const detail: DetailFacts = polluted({
  id: "b1",
  reference: "B-1",
  status: "CONFIRMED" as const,
  startDate: "2031-01-01",
  endDate: "2031-01-08",
  quoteReference: "Q-1",
  agreed: { currency: "GHS", subtotalPesewas: 1000, taxPesewas: 0, totalPesewas: 1000 },
  placements: [placement],
  invoice,
  operatingWindow: "06:00-22:00",
  creativeApproved: false,
  blockers: [{ code: "CREATIVE_NEEDED" as const, message: "Creative approval needed", ...{ cause: SENTINEL } }],
  timeline: { quoteAcceptedAt: null, confirmedAt: at("2031-01-01T00:00:00Z"), paymentVerifiedAt: null, creativeApprovedAt: null, scheduledAt: null, liveAt: null, completedAt: null, cancelledAt: null },
  versions: [version],
  storageEnabled: true,
  role: "ADVERTISER_ADMIN",
});

describe("DTO allowlists (a forbidden field fails these tests)", () => {
  it("every DTO has exactly its allowlisted keys, whatever extra columns the facts carry", () => {
    expect(Object.keys(toPlacementDto(placement)).sort()).toEqual([...PORTAL_PLACEMENT_KEYS].sort());
    expect(Object.keys(toInvoiceDto(invoice)).sort()).toEqual([...PORTAL_INVOICE_KEYS].sort());
    expect(Object.keys(toCreativeVersionDto(version)).sort()).toEqual([...PORTAL_CREATIVE_VERSION_KEYS].sort());
    expect(Object.keys(toBookingDetailDto(detail)).sort()).toEqual([...PORTAL_BOOKING_DETAIL_KEYS].sort());
    const summary = toBookingSummaryDto({ ...polluted({ id: "b1", reference: "B-1", startDate: "2031-01-01", endDate: "2031-01-08", creativeApproved: true, paymentStatus: "PAID" as const, blockers: [] }), status: "LIVE", placements: [{ title: "Wall A", area: "Osu", format: "WALL", ...{ internalName: SENTINEL } }] });
    expect(Object.keys(summary).sort()).toEqual([...PORTAL_BOOKING_SUMMARY_KEYS].sort());
  });

  it("no forbidden key or sentinel value appears anywhere in the detail JSON", () => {
    const json = JSON.stringify(toBookingDetailDto(detail));
    expect(json).not.toContain(SENTINEL);
    const keys = walk(JSON.parse(json));
    for (const bad of FORBIDDEN_PORTAL_KEYS) expect(keys.filter((k) => k === bad || k.endsWith(`.${bad}`)), bad).toEqual([]);
  });

  it("snapshot of every key path of the booking detail DTO", () => {
    expect([...new Set(walk(JSON.parse(JSON.stringify(toBookingDetailDto(detail)))).map((k) => k.replace(/^/, "")))].sort()).toMatchInlineSnapshot(`
      [
        "agreedTotal",
        "agreedTotal.currency",
        "agreedTotal.subtotalPesewas",
        "agreedTotal.taxPesewas",
        "agreedTotal.totalPesewas",
        "blockers",
        "blockers.code",
        "blockers.message",
        "can",
        "can.renew",
        "can.upload",
        "creative",
        "creative.uploadsOpen",
        "creative.versions",
        "creative.versions.assetId",
        "creative.versions.decidedAt",
        "creative.versions.heightPx",
        "creative.versions.id",
        "creative.versions.mime",
        "creative.versions.rejectionReason",
        "creative.versions.status",
        "creative.versions.uploadedAt",
        "creative.versions.versionNo",
        "creative.versions.widthPx",
        "delivery",
        "delivery.available",
        "delivery.message",
        "delivery.reports",
        "endDate",
        "id",
        "invoice",
        "invoice.currency",
        "invoice.issuedAt",
        "invoice.outstandingPesewas",
        "invoice.paidPesewas",
        "invoice.paymentLabel",
        "invoice.paymentStatus",
        "invoice.reference",
        "invoice.subtotalPesewas",
        "invoice.taxPesewas",
        "invoice.totalPesewas",
        "placements",
        "placements.amountPesewas",
        "placements.area",
        "placements.creativeSpec",
        "placements.discountPesewas",
        "placements.endDate",
        "placements.format",
        "placements.heightMm",
        "placements.mediaPesewas",
        "placements.orientation",
        "placements.productionPesewas",
        "placements.quantity",
        "placements.resolutionHeightPx",
        "placements.resolutionWidthPx",
        "placements.startDate",
        "placements.taxPesewas",
        "placements.title",
        "placements.unitRatePesewas",
        "placements.widthMm",
        "quoteReference",
        "reference",
        "schedule",
        "schedule.operatingWindow",
        "startDate",
        "status",
        "statusLabel",
        "timeline",
        "timeline.at",
        "timeline.key",
        "timeline.label",
      ]
    `);
  });

  it("the rejection reason is shown only on REJECTED versions, and the asset id only once verified", () => {
    const base = { id: "v", versionNo: 2, createdAt: at("2031-01-01T00:00:00Z"), mime: "image/png", widthPx: 1, heightPx: 1, decisionAt: null, rejectionReason: "stale text", fileAssetId: "a", assetStatus: "QUARANTINED" };
    expect(toCreativeVersionDto({ ...base, status: "QUARANTINED" })).toMatchObject({ status: "CHECKING", rejectionReason: null, assetId: null });
    expect(toCreativeVersionDto({ ...base, status: "UPLOADED" }).status).toBe("CHECKING");
    expect(toCreativeVersionDto({ ...base, status: "APPROVED", assetStatus: "VERIFIED" })).toMatchObject({ rejectionReason: null, assetId: "a" });
    expect(toCreativeVersionDto({ ...base, status: "REJECTED" })).toMatchObject({ rejectionReason: "stale text" });
  });

  it("the delivery tab lists published reports when the delivery module supplies them", () => {
    const report = { id: "r1", revision: 1, current: true, periodStart: "2031-01-01", periodEnd: "2031-01-08", generatedAt: "2031-01-08T00:00:00.000Z", publishedAt: "2031-01-08T01:00:00.000Z", sourceCoverage: {}, snapshot: { schemaVersion: 1 as const, kind: "SCREEN" as const, inputs: { loopSeconds: null, operatingWindows: [], vendorAggregate: null }, screen: null, wall: null, notes: [] } };
    expect(toBookingDetailDto({ ...detail, reports: [report] }).delivery).toEqual({ available: true, message: "Published delivery reports.", reports: [report] });
  });

  it("the delivery tab is an honest empty state and upload rights follow role and state", () => {
    const d = toBookingDetailDto(detail);
    expect(d.delivery).toEqual({ available: false, message: "Delivery reports will appear here once available.", reports: [] });
    expect(d.can).toEqual({ upload: true, renew: false });
    expect(toBookingDetailDto({ ...detail, role: "ADVERTISER_VIEWER" }).can).toEqual({ upload: false, renew: false });
    expect(toBookingDetailDto({ ...detail, status: "LIVE" }).can).toEqual({ upload: true, renew: true });
    expect(toBookingDetailDto({ ...detail, status: "COMPLETED" }).can).toEqual({ upload: false, renew: true });
    expect(toBookingDetailDto({ ...detail, storageEnabled: false }).creative.uploadsOpen).toBe(false);
  });
});
