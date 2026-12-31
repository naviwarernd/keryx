/**
 * Delivery evidence, import and report types (Release B9, ADR 0012). Everything here is about what a device or a person RECORDED:
 * posted, inspected, removed, completed plays, covered time, documented downtime. There is deliberately no field for viewers, impressions,
 * reach, audience, footfall, sales or conversions, and none may be added without a measured source (see the guard in delivery.test.ts).
 */

export const IMPORT_MODES = ["dry_run", "apply"] as const;
export const IMPORT_FORMATS = ["CSV", "JSON"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

/** Row outcomes of the import classifier. OUT_OF_WINDOW also covers rows outside the declared export coverage. */
export const REJECT_CODES = ["MALFORMED", "NON_COMPLETED_OUTCOME", "CLOCK_SKEW", "UNKNOWN_DEVICE", "UNKNOWN_CAMPAIGN_OR_CREATIVE", "OUT_OF_WINDOW", "DUPLICATE"] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

/** Bounds on one import. Enforced on the raw text before parsing and on the parsed rows. */
export const IMPORT_LIMITS = { maxBytes: 2 * 1024 * 1024, maxRows: 10_000, maxColumns: 60, maxFieldChars: 500, maxGaps: 50, maxDevices: 50, maxSamples: 50 } as const;
/** A play may start at most this far in the future (device clock skew) before it is rejected as CLOCK_SKEW. */
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60_000;

export type TimeFormat = "ISO8601" | "EPOCH_SECONDS" | "EPOCH_MILLIS" | "LOCAL_DATETIME";

/** CMS-agnostic mapping chosen at import time and stored on the batch for audit. */
export type ImportMapping = {
  sourceSystem: string;
  columns: { eventId: string; deviceRef: string; creativeRef: string; startedAt: string; completedAt?: string; duration?: string; outcome?: string };
  time: { format: TimeFormat; timezone: string };
  durationUnit: "SECONDS" | "MILLISECONDS";
  /** Outcome values that mean a completed play. Anything else, or an unlisted value, is NON_COMPLETED_OUTCOME. Required when an outcome column is mapped. */
  completedValues: string[];
  /** Explicit statement that the export lists completed plays only (no outcome column). */
  assumeAllCompleted: boolean;
};

export type DeclaredGap = { from: string; to: string; note?: string };
export type DeclaredCoverage = { start: string; end: string; gaps: DeclaredGap[]; deviceRefs: string[] };

export type NormalizedEvent = { externalEventId: string; deviceRef: string; creativeRef: string; startedAt: Date; completedAt: Date; durationMs: number };
export type ClassifiedRow = { row: number; code: RejectCode } | { row: number; event: NormalizedEvent };

export type RejectCounts = Partial<Record<RejectCode, number>>;

export type ImportPreview = {
  mode: "dry_run";
  sourceSystem: string;
  fileSha256: string;
  rowsParsed: number;
  rowsAccepted: number;
  rowsDuplicate: number;
  /** Rows rejected for any reason other than DUPLICATE. */
  rowsRejected: number;
  /** Counts per reason code, DUPLICATE included. */
  rejectCounts: RejectCounts;
  /** Row numbers and codes only (1 = first data row). Raw log content is never echoed. */
  rejectedSamples: Array<{ row: number; code: RejectCode }>;
  coverage: { start: string; end: string; gaps: number; devices: string[] };
  previewToken: string;
};

export type ImportResult = {
  mode: "apply";
  replayed: boolean;
  batchId: string;
  sourceSystem: string;
  fileSha256: string;
  rowsParsed: number;
  rowsInserted: number;
  rowsDuplicate: number;
  rowsRejected: number;
  rejectCounts: RejectCounts;
  coverageRows: number;
};

// ---------------------------------------------------------------- metrics

export type MetricStatus = "KNOWN" | "UNAVAILABLE" | "PARTIAL";
export type Metric = { status: MetricStatus; value: number | null; unit: "plays" | "seconds" | "ratio" | "days"; basis: string };

export type OperatingWindow = { startDate: string; endDate: string; startTime: string; endTime: string };
export type VendorAggregate = { plays: number; method: string; coverageNote: string };

export type ReportMetrics = {
  /** CALENDAR when no operating windows were entered: only calendar coverage can then be judged, and plan figures stay unavailable. */
  operatingBasis: "WINDOWS" | "CALENDAR";
  scheduledPlays: Metric;
  contractedSeconds: Metric;
  completedPlays: Metric;
  coverageRatio: Metric;
  downtimeSeconds: Metric;
  unknownSeconds: Metric;
  uptime: Metric;
  deliveryRate: Metric;
  vendorAggregatePlays: Metric;
};

export type WallSummary = {
  postedOn: string | null;
  inspectionDates: string[];
  removedOn: string | null;
  daysCovered: Metric;
  incidents: Array<{ from: string | null; to: string | null; state: string }>;
};

/** What a report row stores in metrics_snapshot. `inputs` makes the figures reproducible from the stored record. */
export type ReportSnapshot = {
  schemaVersion: 1;
  kind: "SCREEN" | "WALL" | "MIXED";
  inputs: { loopSeconds: number | null; operatingWindows: OperatingWindow[]; vendorAggregate: VendorAggregate | null };
  screen: ReportMetrics | null;
  wall: WallSummary | null;
  notes: string[];
};

export type ReportDto = {
  id: string;
  bookingId: string;
  revision: number;
  periodStart: string;
  periodEnd: string;
  generatedAt: Date;
  status: "DRAFT" | "APPROVED" | "PUBLISHED";
  publishedAt: Date | null;
  version: number;
  sourceCoverage: unknown;
  snapshot: ReportSnapshot;
};

/** Portal projection of a published report: explicit allowlist, no staff ids, no internal ids beyond the report id. */
export type PortalReportDto = {
  id: string;
  revision: number;
  current: boolean;
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  publishedAt: string;
  sourceCoverage: unknown;
  snapshot: ReportSnapshot;
};
export const PORTAL_REPORT_KEYS = ["id", "revision", "current", "periodStart", "periodEnd", "generatedAt", "publishedAt", "sourceCoverage", "snapshot"] as const satisfies ReadonlyArray<keyof PortalReportDto>;

export const EVIDENCE_LABELS = { PENDING: "Pending review", APPROVED: "Accepted", REJECTED: "Rejected" } as const;

export type EvidenceDto = {
  id: string;
  bookingLineId: string;
  kind: string;
  capturedAt: Date;
  locationVerificationMethod: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  statusLabel: string;
  rejectionReason: string | null;
  reviewedAt: Date | null;
  rightsAckAt: Date | null;
  fileAssetId: string;
  version: number;
  createdAt: Date;
};
