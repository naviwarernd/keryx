import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import * as bookingsRepo from "@/modules/bookings/repo";
import { findActiveMember } from "@/modules/creatives/repo";
import { can } from "@/modules/identity/membership-policy";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import * as portalRepo from "@/modules/portal/repo";
import { toEvidenceDto } from "./evidence";
import { computeMetrics, dateToMs, mergeIntervals, subtractIntervals, summarizeWall, type Interval } from "./metrics";
import { renderReportCsv, renderReportHtml } from "./render";
import * as repo from "./repo";
import { createReportSchema, publishReportSchema } from "./schema";
import { PORTAL_REPORT_KEYS, type EvidenceDto, type PortalReportDto, type ReportDto, type ReportSnapshot } from "./types";

/**
 * Delivery reports (Release B9, ADR 0012). A DRAFT is a computed snapshot of recorded facts. Publishing makes that exact row an immutable
 * revision (database trigger); a correction is a new draft with the next revision number, published separately. The portal only ever sees
 * PUBLISHED rows of the caller's own organization, through an explicit allowlist. The booking row lock serializes revision numbers and the
 * publish, and publishing bumps the booking version because it changes the B5 completion gate.
 */

type Ctx = Pick<StaffContext, "userId">;
type Options = { requestId?: string };
export type ReportDeps = { now?: Date };
export type MemberClaim = { userId: string; organizationId: string };

const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = (what = "Not found.") => new AdminError("NOT_FOUND", what);
const STALE = "This report changed since you loaded it. Reload and try again.";
const REPORTABLE = new Set(["LIVE", "COMPLETED"]);
const SCOPE_NOTE = "Plays are completed device-log events. This report does not measure viewers, impressions, reach or sales.";

export function toReportDto(r: repo.ReportRow): ReportDto {
  return { id: r.id, bookingId: r.bookingId, revision: r.revision, periodStart: r.periodStart, periodEnd: r.periodEnd, generatedAt: r.generatedAt, status: r.status, publishedAt: r.publishedAt, version: r.version, sourceCoverage: r.sourceCoverage, snapshot: r.metricsSnapshot as ReportSnapshot };
}

async function build(tx: DbExecutor, booking: bookingsRepo.BookingRow, d: ReturnType<typeof createReportSchema.parse>) {
  const lines = await repo.linesOfBooking(tx, booking.id);
  const screen = lines.filter((l) => l.format === "SCREEN");
  const wall = lines.filter((l) => l.format === "WALL");
  const from = new Date(dateToMs(d.periodStart));
  const to = new Date(dateToMs(d.periodEnd));
  const vendorAggregate = d.vendorAggregate ?? null;
  const loopSeconds = d.loopSeconds ?? null;
  const notes = [SCOPE_NOTE];
  let screenMetrics: ReportSnapshot["screen"] = null;
  let coverageMeta: Array<{ sourceSystem: string; fileSha256: string; gaps: Array<{ from: string; to: string }> }> = [];
  let expected: string[] = [];
  let withCoverage = 0;
  if (screen.length) {
    const lineIds = screen.map((l) => l.id);
    const placementIds = [...new Set(screen.map((l) => l.placementId))];
    const coverage = await repo.coverageOfLines(tx, lineIds);
    const byDevice = new Map<string, Interval[]>();
    const batches = new Map<string, (typeof coverageMeta)[number]>();
    for (const c of coverage) {
      const gaps = mergeIntervals(((c.knownGaps as Array<{ from: string; to: string }>) ?? []).map((g): Interval => [Date.parse(g.from), Date.parse(g.to)]));
      const clipped: Interval = [Math.max(c.coveredFrom.getTime(), from.getTime()), Math.min(c.coveredTo.getTime(), to.getTime())];
      if (clipped[1] > clipped[0]) byDevice.set(c.deviceRef, [...(byDevice.get(c.deviceRef) ?? []), ...subtractIntervals([clipped], gaps)]);
      batches.set(c.batchId, { sourceSystem: c.sourceSystem, fileSha256: c.fileSha256, gaps: gaps.map(([a, b]) => ({ from: new Date(a).toISOString(), to: new Date(b).toISOString() })) });
    }
    expected = await repo.expectedDevices(tx, placementIds);
    const incidents = (await repo.incidentsForPeriod(tx, placementIds, from, to)).map((i) => ({ from: i.affectedFrom?.getTime() ?? null, to: i.affectedTo?.getTime() ?? null }));
    screenMetrics = computeMetrics({
      periodStart: d.periodStart,
      periodEnd: d.periodEnd,
      loopSeconds,
      operatingWindows: d.operatingWindows,
      completedPlays: await repo.completedEventCount(tx, lineIds, from, to),
      devices: [...byDevice].map(([deviceRef, intervals]) => ({ deviceRef, intervals: mergeIntervals(intervals) })),
      expectedDevices: expected,
      incidents,
      vendorAggregate,
    });
    coverageMeta = [...batches.values()];
    withCoverage = byDevice.size;
    if (expected.length === 0) notes.push("No device is mapped to this placement, so log coverage cannot be judged.");
  }
  let wallSummary: ReportSnapshot["wall"] = null;
  if (wall.length) {
    const lineIds = wall.map((l) => l.id);
    const placementIds = [...new Set(wall.map((l) => l.placementId))];
    const evidence = await repo.evidenceOfLines(tx, lineIds);
    const incidents = (await repo.incidentsForPeriod(tx, placementIds, from, to)).map((i) => ({ from: i.affectedFrom?.getTime() ?? null, to: i.affectedTo?.getTime() ?? null, state: i.state }));
    wallSummary = summarizeWall({ periodStart: d.periodStart, periodEnd: d.periodEnd, evidence: evidence.map((e) => ({ kind: e.kind, capturedAt: e.capturedAt.getTime(), status: e.status })), incidents });
  }
  const snapshot: ReportSnapshot = { schemaVersion: 1, kind: screen.length && wall.length ? "MIXED" : wall.length ? "WALL" : "SCREEN", inputs: { loopSeconds, operatingWindows: d.operatingWindows, vendorAggregate }, screen: screenMetrics, wall: wallSummary, notes };
  const sourceCoverage = { batches: coverageMeta, expectedDeviceCount: expected.length, devicesWithCoverageCount: withCoverage };
  return { snapshot, sourceCoverage };
}

/** Builds a DRAFT revision from the recorded facts. Writes one report row and one audit row; nothing else changes. */
export async function createReportDraft(db: Database, ctx: Ctx, bookingId: string, input: unknown, options: Options = {}, deps: ReportDeps = {}): Promise<ReportDto> {
  const parsed = createReportSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(bookingId)) throw notFound("Booking not found.");
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const b = await bookingsRepo.lockBookingRow(tx, bookingId);
    if (!b) throw notFound("Booking not found.");
    if (!REPORTABLE.has(b.status)) throw new AdminError("INVALID_TRANSITION", `A report can be drafted for a live or completed booking. This booking is ${b.status.toLowerCase()}.`);
    if (d.periodStart < b.startDate || d.periodEnd > b.endDate) throw invalid({ periodStart: `The period must lie inside the contract dates (${b.startDate} to ${b.endDate}, end not included).` });
    const { snapshot, sourceCoverage } = await build(tx, b, d);
    const row = await repo.insertReport(tx, { bookingId, revision: await repo.nextRevision(tx, bookingId, d.periodStart, d.periodEnd), periodStart: d.periodStart, periodEnd: d.periodEnd, generatedAt: now, sourceCoverage, metricsSnapshot: snapshot });
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "report", entityId: row.id, action: "REPORT_DRAFT_CREATED", metadata: { bookingId, revision: row.revision, kind: snapshot.kind }, requestId: options.requestId });
    return toReportDto(row);
  });
}

/** Publishes one DRAFT as an immutable revision. Stale expectedVersion is 409; an already published or unknown report cannot be published. */
export async function publishReport(db: Database, ctx: Ctx, reportId: string, input: unknown, options: Options = {}, deps: ReportDeps = {}): Promise<ReportDto> {
  const parsed = publishReportSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(reportId)) throw notFound("Report not found.");
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  void deps;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const probe = await repo.findReport(tx, reportId);
    if (!probe) throw notFound("Report not found.");
    const b = await bookingsRepo.lockBookingRow(tx, probe.bookingId);
    const r = await repo.lockReport(tx, reportId);
    if (!b || !r) throw notFound("Report not found.");
    if (r.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (r.status !== "DRAFT") throw new AdminError("INVALID_TRANSITION", "This report is already published. Draft a new revision to correct it.");
    if (b.status === "CANCELLED") throw new AdminError("INVALID_TRANSITION", "A report cannot be published for a cancelled booking.");
    const row = await repo.publishReportRow(tx, r.id, r.version, ctx.userId);
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    // Publishing changes the B5 completion gate, so the booking version moves like every other gate record.
    await bookingsRepo.updateBookingRow(tx, b.id, b.version, {});
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "report", entityId: row.id, action: "REPORT_PUBLISHED", metadata: { bookingId: b.id, revision: row.revision, version: row.version }, requestId: options.requestId });
    return toReportDto(row);
  });
}

export type BookingDeliveryDto = {
  bookingId: string;
  lines: Array<{ id: string; placementId: string; format: string; startDate: string; endDate: string }>;
  evidence: EvidenceDto[];
  reports: ReportDto[];
  expectedDevices: string[];
};

/** Staff view for the booking Delivery section: lines, evidence, and every report revision (drafts included). */
export async function getBookingDelivery(db: Database, ctx: Ctx, bookingId: string): Promise<BookingDeliveryDto> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(bookingId)) throw notFound("Booking not found.");
  const b = await bookingsRepo.findBookingRow(db, bookingId);
  if (!b) throw notFound("Booking not found.");
  const lines = await repo.linesOfBooking(db, bookingId);
  const [evidence, reports, expectedDevices] = await Promise.all([repo.evidenceOfLines(db, lines.map((l) => l.id)), repo.reportsOfBooking(db, bookingId, false), repo.expectedDevices(db, [...new Set(lines.map((l) => l.placementId))])]);
  return { bookingId, lines: lines.map((l) => ({ id: l.id, placementId: l.placementId, format: l.format, startDate: l.startDate, endDate: l.endDate })), evidence: evidence.map(toEvidenceDto), reports: reports.map(toReportDto), expectedDevices };
}

// ---------------------------------------------------------------- portal

async function authorizeMember(executor: DbExecutor, claim: MemberClaim): Promise<void> {
  const userId = typeof claim?.userId === "string" ? claim.userId : "";
  const organizationId = typeof claim?.organizationId === "string" ? claim.organizationId : "";
  if (!userId || !isUuid(organizationId)) throw notFound();
  const member = await findActiveMember(executor, userId, organizationId);
  // Non-members, including staff without a membership, learn nothing: 404. Viewers may read.
  if (!member) throw notFound();
  if (!can(member.role, "VIEW_BOOKINGS")) throw new AdminError("FORBIDDEN", "Access denied.");
}

/** Customers see counts and gap intervals only; vendor system names and import file hashes stay internal. */
export function portalCoverage(raw: unknown): unknown {
  const c = (raw ?? {}) as { batches?: Array<{ fileSha256?: string; gaps?: Array<{ from: string; to: string }> }>; expectedDeviceCount?: number; devicesWithCoverageCount?: number };
  // A re-import of the same file after a mapping fix adds no delivery information: count distinct files and distinct gap intervals.
  const batches = c.batches ?? [];
  const files = new Set(batches.map((b, i) => b.fileSha256 ?? `batch-${i}`));
  const gaps = new Map<string, { from: string; to: string }>();
  for (const b of batches) for (const g of b.gaps ?? []) gaps.set(`${g.from}|${g.to}`, { from: g.from, to: g.to });
  return {
    importCount: files.size,
    gaps: [...gaps.values()],
    expectedDeviceCount: c.expectedDeviceCount ?? 0,
    devicesWithCoverageCount: c.devicesWithCoverageCount ?? 0,
  };
}

/** Explicit allowlist projection of a PUBLISHED row. */
export function toPortalReportDto(r: repo.ReportRow, current: boolean): PortalReportDto {
  const source: PortalReportDto = { id: r.id, revision: r.revision, current, periodStart: r.periodStart, periodEnd: r.periodEnd, generatedAt: r.generatedAt.toISOString(), publishedAt: (r.publishedAt ?? r.generatedAt).toISOString(), sourceCoverage: portalCoverage(r.sourceCoverage), snapshot: r.metricsSnapshot as ReportSnapshot };
  return Object.fromEntries(PORTAL_REPORT_KEYS.map((k) => [k, source[k]])) as PortalReportDto;
}

async function ownPublished(executor: DbExecutor, member: MemberClaim, bookingId: string) {
  await authorizeMember(executor, member);
  if (!isUuid(bookingId)) throw notFound();
  const found = await portalRepo.findOwnBookingRow(executor, member.organizationId, bookingId);
  if (!found) throw notFound();
  const rows = await repo.reportsOfBooking(executor, bookingId, true);
  const newest = new Map<string, number>();
  for (const r of rows) newest.set(`${r.periodStart}|${r.periodEnd}`, Math.max(newest.get(`${r.periodStart}|${r.periodEnd}`) ?? 0, r.revision));
  return { reference: found.b.reference, rows, isCurrent: (r: repo.ReportRow) => newest.get(`${r.periodStart}|${r.periodEnd}`) === r.revision };
}

/** Own-organization PUBLISHED reports only. A foreign or unknown booking is the same 404; drafts are never selected. */
export async function listPublishedReports(db: Database, member: MemberClaim, bookingId: string): Promise<{ available: boolean; message: string; reports: PortalReportDto[] }> {
  const own = await ownPublished(db, member, bookingId);
  const reports = own.rows.map((r) => toPortalReportDto(r, own.isCurrent(r)));
  return { available: reports.length > 0, message: reports.length ? "Published delivery reports." : "Delivery reports will appear here once available.", reports };
}

export type ReportDownload = { body: string; contentType: string; filename: string };

export async function downloadPublishedReport(db: Database, member: MemberClaim, bookingId: string, reportId: string, format: unknown): Promise<ReportDownload> {
  if (format !== "html" && format !== "csv") throw invalid({ format: "Use html or csv" });
  const own = await ownPublished(db, member, bookingId);
  const row = isUuid(reportId) ? own.rows.find((r) => r.id === reportId) : undefined;
  if (!row) throw notFound();
  const dto = toPortalReportDto(row, own.isCurrent(row));
  const base = `delivery-report-${row.id}`;
  return format === "csv" ? { body: renderReportCsv(dto, own.reference), contentType: "text/csv; charset=utf-8", filename: `${base}.csv` } : { body: renderReportHtml(dto, own.reference), contentType: "text/html; charset=utf-8", filename: `${base}.html` };
}
