import type { PaymentStatus } from "@/modules/billing/types";
import type { PortalReportDto } from "@/modules/delivery/types";
import type { BlockerCode, BookingStatus } from "@/modules/bookings/pure";
import type {
  PortalBlocker,
  PortalBookingDetail,
  PortalBookingSummary,
  PortalCreativeStatus,
  PortalCreativeVersion,
  PortalInvoice,
  PortalPaymentLabel,
  PortalPlacement,
  PortalStatusLabel,
  PortalTimelineEntry,
  PortalTimelineKey,
} from "./types";

/**
 * Pure derivation for the advertiser portal (Release B7, ADR 0011). No database, no clock, no server-only imports.
 * Every DTO builder lists its fields by name: a row is never spread, so a column added to a table cannot leak by accident.
 */

// ------------------------------------------------------------------ status label

/**
 * The label comes from the authoritative booking state. A CONFIRMED booking is "Awaiting creative" until every line has an approved creative,
 * then "Payment pending" until the invoice is fully paid by VERIFIED payments, then plain "Confirmed" (waiting for Keryx to schedule).
 * Blockers are NOT folded into the label: they are listed separately and can exist beside any label.
 */
export function deriveStatusLabel(input: { status: BookingStatus; creativeApproved: boolean; paymentStatus: PaymentStatus | null }): PortalStatusLabel {
  switch (input.status) {
    case "CANCELLED":
      return "Cancelled";
    case "COMPLETED":
      return "Completed";
    case "LIVE":
      return "Live";
    case "SCHEDULED":
      return "Scheduled";
    case "CONFIRMED":
      if (!input.creativeApproved) return "Awaiting creative";
      if (input.paymentStatus !== "PAID") return "Payment pending";
      return "Confirmed";
  }
}

/** Invoice payment label from the derived status (verified payments minus refunds). Reported money never counts. */
export function derivePaymentLabel(status: PaymentStatus | null): PortalPaymentLabel {
  if (status === null) return "Invoice pending";
  if (status === "UNPAID") return "Payment pending";
  if (status === "PARTIAL") return "Partly paid";
  if (status === "PAID") return "Paid";
  return "Refunded";
}

// ------------------------------------------------------------------ blockers

/**
 * Advertiser wording for the B5 gate blockers. The cause of an incident, the placement readiness details and the schedule device are never named.
 * END_DATE_PASSED, END_DATE_NOT_PASSED and REPORT_EVIDENCE_NOT_APPROVED are staff-only concerns and are dropped.
 */
export function toPortalBlockers(codes: readonly BlockerCode[], status: BookingStatus): PortalBlocker[] {
  const out: PortalBlocker[] = [];
  const add = (b: PortalBlocker) => {
    if (!out.some((x) => x.code === b.code)) out.push(b);
  };
  for (const code of codes) {
    if (code === "INVOICE_MISSING" || code === "INVOICE_VOID") add({ code: "INVOICE_PENDING", message: "Waiting for your invoice" });
    else if (code === "PAYMENT_NOT_PAID") add({ code: "PAYMENT_PENDING", message: "Waiting for payment verification" });
    else if (code === "CREATIVE_NOT_APPROVED") add({ code: "CREATIVE_NEEDED", message: "Creative approval needed" });
    else if (code === "PLACEMENT_NOT_ELIGIBLE") add({ code: "PLACEMENT_UNAVAILABLE", message: "Placement temporarily unavailable" });
    else if (code === "OPEN_INCIDENT") add(status === "LIVE" ? { code: "PAUSED", message: "Temporarily paused" } : { code: "PAUSED", message: "Under review" });
    else if (code === "SCHEDULE_NOT_RECORDED") add({ code: "SCHEDULE_PENDING", message: "Waiting for schedule confirmation" });
    else if (code === "START_DATE_NOT_REACHED") add({ code: "START_DATE_PENDING", message: "Waiting for the start date" });
  }
  return out;
}

/** Which forward move the blockers are computed for. Final states and LIVE only surface incident blockers. */
export function blockerTarget(status: BookingStatus): "SCHEDULED" | "LIVE" | null {
  return status === "CONFIRMED" ? "SCHEDULED" : status === "SCHEDULED" ? "LIVE" : null;
}

// ------------------------------------------------------------------ timeline

export type TimelineFacts = {
  quoteAcceptedAt: Date | null;
  confirmedAt: Date;
  paymentVerifiedAt: Date | null;
  creativeApprovedAt: Date | null;
  scheduledAt: Date | null;
  liveAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
};

const TIMELINE_LABELS: ReadonlyArray<readonly [PortalTimelineKey, keyof TimelineFacts, string]> = [
  ["QUOTE_ACCEPTED", "quoteAcceptedAt", "Quote accepted"],
  ["BOOKING_CONFIRMED", "confirmedAt", "Booking confirmed"],
  ["PAYMENT_VERIFIED", "paymentVerifiedAt", "Payment verified"],
  ["CREATIVE_APPROVED", "creativeApprovedAt", "Creative approved"],
  ["SCHEDULED", "scheduledAt", "Scheduled"],
  ["LIVE", "liveAt", "Live"],
  ["COMPLETED", "completedAt", "Completed"],
  ["CANCELLED", "cancelledAt", "Cancelled"],
];

/** Milestones from REAL recorded timestamps only: a milestone without a timestamp is omitted, never estimated. Oldest first, ties in lifecycle order. */
export function buildTimeline(facts: TimelineFacts): PortalTimelineEntry[] {
  const entries: Array<PortalTimelineEntry & { order: number }> = [];
  TIMELINE_LABELS.forEach(([key, field, label], order) => {
    const at = facts[field];
    if (at instanceof Date && !Number.isNaN(at.getTime())) entries.push({ key, label, at: at.toISOString(), order });
  });
  entries.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
  return entries.map((e) => ({ key: e.key, label: e.label, at: e.at }));
}

// ------------------------------------------------------------------ renewal

export const RENEWABLE_STATUSES: readonly BookingStatus[] = ["LIVE", "COMPLETED"];

export function renewalEligibility(status: string, role: string): { eligible: boolean; reason: "OK" | "STATUS" | "ROLE" } {
  if (role !== "ADVERTISER_ADMIN") return { eligible: false, reason: "ROLE" };
  if (!(RENEWABLE_STATUSES as readonly string[]).includes(status)) return { eligible: false, reason: "STATUS" };
  return { eligible: true, reason: "OK" };
}

// ------------------------------------------------------------------ creative

export function portalCreativeStatus(status: string): PortalCreativeStatus {
  if (status === "IN_REVIEW" || status === "APPROVED" || status === "REJECTED" || status === "SUPERSEDED") return status;
  // UPLOADED and QUARANTINED are internal checking states. The scan outcome is never shown.
  return "CHECKING";
}

// ------------------------------------------------------------------ DTO builders (explicit projections)

type Money = number | bigint | string;
const money = (v: Money): string => BigInt(v).toString();

export type PlacementFacts = {
  title: string;
  area: string;
  format: "WALL" | "SCREEN";
  startDate: string;
  endDate: string;
  quantity: number;
  widthMm: number | null;
  heightMm: number | null;
  resolutionWidthPx: number | null;
  resolutionHeightPx: number | null;
  orientation: "LANDSCAPE" | "PORTRAIT" | null;
  creativeSpec: string | null;
  unitRatePesewas: Money;
  mediaPesewas: Money;
  productionPesewas: Money;
  discountPesewas: Money;
  taxPesewas: Money;
  amountPesewas: Money;
};

export function toPlacementDto(f: PlacementFacts): PortalPlacement {
  return {
    title: f.title,
    area: f.area,
    format: f.format,
    startDate: f.startDate,
    endDate: f.endDate,
    quantity: f.quantity,
    widthMm: f.widthMm,
    heightMm: f.heightMm,
    resolutionWidthPx: f.resolutionWidthPx,
    resolutionHeightPx: f.resolutionHeightPx,
    orientation: f.orientation,
    creativeSpec: f.creativeSpec,
    unitRatePesewas: money(f.unitRatePesewas),
    mediaPesewas: money(f.mediaPesewas),
    productionPesewas: money(f.productionPesewas),
    discountPesewas: money(f.discountPesewas),
    taxPesewas: money(f.taxPesewas),
    amountPesewas: money(f.amountPesewas),
  };
}

export type InvoiceFacts = {
  reference: string;
  currency: string;
  subtotalPesewas: Money;
  taxPesewas: Money;
  totalPesewas: Money;
  issuedAt: Date;
  paymentStatus: PaymentStatus;
  netPesewas: Money;
  outstandingPesewas: Money;
};

export function toInvoiceDto(f: InvoiceFacts): PortalInvoice {
  return {
    reference: f.reference,
    currency: f.currency,
    subtotalPesewas: money(f.subtotalPesewas),
    taxPesewas: money(f.taxPesewas),
    totalPesewas: money(f.totalPesewas),
    issuedAt: f.issuedAt.toISOString(),
    paymentStatus: f.paymentStatus,
    paymentLabel: derivePaymentLabel(f.paymentStatus),
    paidPesewas: money(f.netPesewas),
    outstandingPesewas: money(f.outstandingPesewas),
  };
}

export type CreativeVersionFacts = {
  id: string;
  versionNo: number;
  status: string;
  createdAt: Date;
  mime: string;
  widthPx: number | null;
  heightPx: number | null;
  decisionAt: Date | null;
  rejectionReason: string | null;
  fileAssetId: string;
  assetStatus: string;
};

export function toCreativeVersionDto(f: CreativeVersionFacts): PortalCreativeVersion {
  const status = portalCreativeStatus(f.status);
  return {
    id: f.id,
    versionNo: f.versionNo,
    status,
    uploadedAt: f.createdAt.toISOString(),
    mime: f.mime,
    widthPx: f.widthPx,
    heightPx: f.heightPx,
    decidedAt: f.decisionAt ? f.decisionAt.toISOString() : null,
    rejectionReason: status === "REJECTED" ? f.rejectionReason : null,
    assetId: f.assetStatus === "VERIFIED" ? f.fileAssetId : null,
  };
}

export type SummaryFacts = {
  id: string;
  reference: string;
  status: BookingStatus;
  startDate: string;
  endDate: string;
  placements: Array<{ title: string; area: string; format: "WALL" | "SCREEN" }>;
  creativeApproved: boolean;
  paymentStatus: PaymentStatus | null;
  blockers: PortalBlocker[];
};

export function toBookingSummaryDto(f: SummaryFacts): PortalBookingSummary {
  return {
    id: f.id,
    reference: f.reference,
    status: f.status,
    statusLabel: deriveStatusLabel({ status: f.status, creativeApproved: f.creativeApproved, paymentStatus: f.paymentStatus }),
    startDate: f.startDate,
    endDate: f.endDate,
    placements: f.placements.map((p) => ({ title: p.title, area: p.area, format: p.format })),
    paymentLabel: derivePaymentLabel(f.paymentStatus),
    blockerCount: f.blockers.length,
  };
}

export const DELIVERY_EMPTY_MESSAGE = "Delivery reports will appear here once available.";

export type DetailFacts = {
  id: string;
  reference: string;
  status: BookingStatus;
  startDate: string;
  endDate: string;
  quoteReference: string;
  agreed: { currency: string; subtotalPesewas: Money; taxPesewas: Money; totalPesewas: Money };
  placements: PlacementFacts[];
  invoice: InvoiceFacts | null;
  operatingWindow: string | null;
  creativeApproved: boolean;
  blockers: PortalBlocker[];
  timeline: TimelineFacts;
  versions: CreativeVersionFacts[];
  storageEnabled: boolean;
  role: string;
  /** Own-organization PUBLISHED reports, already projected by the delivery module (ADR 0012). */
  reports?: PortalReportDto[];
};

export function toBookingDetailDto(f: DetailFacts): PortalBookingDetail {
  const paymentStatus = f.invoice ? f.invoice.paymentStatus : null;
  const uploadable = f.status === "CONFIRMED" || f.status === "SCHEDULED" || f.status === "LIVE";
  return {
    id: f.id,
    reference: f.reference,
    status: f.status,
    statusLabel: deriveStatusLabel({ status: f.status, creativeApproved: f.creativeApproved, paymentStatus }),
    startDate: f.startDate,
    endDate: f.endDate,
    quoteReference: f.quoteReference,
    agreedTotal: { currency: f.agreed.currency, subtotalPesewas: money(f.agreed.subtotalPesewas), taxPesewas: money(f.agreed.taxPesewas), totalPesewas: money(f.agreed.totalPesewas) },
    placements: f.placements.map(toPlacementDto),
    invoice: f.invoice ? toInvoiceDto(f.invoice) : null,
    schedule: f.operatingWindow ? { operatingWindow: f.operatingWindow } : null,
    blockers: f.blockers.map((b) => ({ code: b.code, message: b.message })),
    timeline: buildTimeline(f.timeline),
    creative: { versions: f.versions.map(toCreativeVersionDto), uploadsOpen: f.storageEnabled && uploadable },
    delivery: { available: (f.reports ?? []).length > 0, message: (f.reports ?? []).length > 0 ? "Published delivery reports." : DELIVERY_EMPTY_MESSAGE, reports: f.reports ?? [] },
    can: { upload: f.role === "ADVERTISER_ADMIN" && uploadable, renew: renewalEligibility(f.status, f.role).eligible },
  };
}
