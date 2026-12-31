import type { PaymentStatus } from "@/modules/billing/types";
import type { PortalReportDto } from "@/modules/delivery/types";

/**
 * Advertiser portal read models (Release B7, ADR 0011). Every DTO is an explicit projection: fields are listed by name in
 * derive.ts and never spread from a row. The *_KEYS arrays are the allowlist the unit test checks the DTOs against, so adding a
 * field to a DTO without adding it here (and reviewing it) fails the test.
 */

export type PortalStatusLabel = "Awaiting creative" | "Payment pending" | "Confirmed" | "Scheduled" | "Live" | "Completed" | "Cancelled";

export type PortalBlockerCode = "INVOICE_PENDING" | "PAYMENT_PENDING" | "CREATIVE_NEEDED" | "PLACEMENT_UNAVAILABLE" | "PAUSED" | "SCHEDULE_PENDING" | "START_DATE_PENDING";
export type PortalBlocker = { code: PortalBlockerCode; message: string };

export type PortalPaymentLabel = "Invoice pending" | "Payment pending" | "Partly paid" | "Paid" | "Refunded";

export type PortalTimelineKey = "QUOTE_ACCEPTED" | "BOOKING_CONFIRMED" | "PAYMENT_VERIFIED" | "CREATIVE_APPROVED" | "SCHEDULED" | "LIVE" | "COMPLETED" | "CANCELLED";
export type PortalTimelineEntry = { key: PortalTimelineKey; label: string; at: string };

export type PortalCreativeStatus = "CHECKING" | "IN_REVIEW" | "APPROVED" | "REJECTED" | "SUPERSEDED";

export type PortalPlacement = {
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
  unitRatePesewas: string;
  mediaPesewas: string;
  productionPesewas: string;
  discountPesewas: string;
  taxPesewas: string;
  amountPesewas: string;
};

export type PortalInvoice = {
  reference: string;
  currency: string;
  subtotalPesewas: string;
  taxPesewas: string;
  totalPesewas: string;
  issuedAt: string;
  paymentStatus: PaymentStatus;
  paymentLabel: PortalPaymentLabel;
  paidPesewas: string;
  outstandingPesewas: string;
};

export type PortalCreativeVersion = {
  id: string;
  versionNo: number;
  status: PortalCreativeStatus;
  uploadedAt: string;
  mime: string;
  widthPx: number | null;
  heightPx: number | null;
  decidedAt: string | null;
  /** Staff-written text meant for the advertiser (ADR 0011). Only present on REJECTED versions. */
  rejectionReason: string | null;
  /** The asset id for the secure download route. Only set once the file is verified. */
  assetId: string | null;
};

export type PortalBookingSummary = {
  id: string;
  reference: string;
  status: string;
  statusLabel: PortalStatusLabel;
  startDate: string;
  endDate: string;
  placements: Array<{ title: string; area: string; format: "WALL" | "SCREEN" }>;
  paymentLabel: PortalPaymentLabel;
  blockerCount: number;
};

export type PortalBookingDetail = {
  id: string;
  reference: string;
  status: string;
  statusLabel: PortalStatusLabel;
  startDate: string;
  endDate: string;
  quoteReference: string;
  agreedTotal: { currency: string; subtotalPesewas: string; taxPesewas: string; totalPesewas: string };
  placements: PortalPlacement[];
  invoice: PortalInvoice | null;
  schedule: { operatingWindow: string } | null;
  blockers: PortalBlocker[];
  timeline: PortalTimelineEntry[];
  creative: { versions: PortalCreativeVersion[]; uploadsOpen: boolean };
  delivery: { available: boolean; message: string; reports: PortalReportDto[] };
  can: { upload: boolean; renew: boolean };
};

export type PortalOrganizationChoice = { id: string; displayName: string; role: "ADVERTISER_ADMIN" | "ADVERTISER_VIEWER" };

export type PortalRenewalResult = { reference: string; received: true };

// ------------------------------------------------------------------ allowlists

type Keys<T> = ReadonlyArray<keyof T & string>;

export const PORTAL_BOOKING_SUMMARY_KEYS = ["id", "reference", "status", "statusLabel", "startDate", "endDate", "placements", "paymentLabel", "blockerCount"] as const satisfies Keys<PortalBookingSummary>;
export const PORTAL_BOOKING_DETAIL_KEYS = ["id", "reference", "status", "statusLabel", "startDate", "endDate", "quoteReference", "agreedTotal", "placements", "invoice", "schedule", "blockers", "timeline", "creative", "delivery", "can"] as const satisfies Keys<PortalBookingDetail>;
export const PORTAL_PLACEMENT_KEYS = [
  "title", "area", "format", "startDate", "endDate", "quantity", "widthMm", "heightMm", "resolutionWidthPx", "resolutionHeightPx", "orientation", "creativeSpec",
  "unitRatePesewas", "mediaPesewas", "productionPesewas", "discountPesewas", "taxPesewas", "amountPesewas",
] as const satisfies Keys<PortalPlacement>;
export const PORTAL_INVOICE_KEYS = ["reference", "currency", "subtotalPesewas", "taxPesewas", "totalPesewas", "issuedAt", "paymentStatus", "paymentLabel", "paidPesewas", "outstandingPesewas"] as const satisfies Keys<PortalInvoice>;
export const PORTAL_CREATIVE_VERSION_KEYS = ["id", "versionNo", "status", "uploadedAt", "mime", "widthPx", "heightPx", "decidedAt", "rejectionReason", "assetId"] as const satisfies Keys<PortalCreativeVersion>;
export const PORTAL_ORGANIZATION_KEYS = ["id", "displayName", "role"] as const satisfies Keys<PortalOrganizationChoice>;

/** Names that must never appear anywhere in a portal DTO, at any depth. Used by tests as a second line of defence. */
export const FORBIDDEN_PORTAL_KEYS = [
  "internalName", "privateAddress", "privateContact", "latitude", "longitude", "allocationRationale", "scheduleSnapshot", "scopeSnapshot", "termsSnapshot", "taxSnapshot",
  "contractRef", "termsVersion", "acceptanceNote", "clearanceRef", "regulatoryClearanceRef", "provider", "evidenceNote", "deviceReference", "loopDescription",
  "storageKey", "sha256", "scanStatus", "scanEngine", "scanOverrideReason", "scanOverrideAt", "scanOverrideBy", "cause", "response", "makegoodDecision", "createdBy", "issuedBy",
  "decisionBy", "uploadedBy", "recordedBy", "confirmedBy", "acceptedBy", "billingContact", "billingName", "organizationId", "hostShare", "payments", "adjustments", "voidReason",
] as const;
