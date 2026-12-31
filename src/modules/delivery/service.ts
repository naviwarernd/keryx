import "server-only";
import { randomUUID } from "node:crypto";
import type { Database, DbExecutor } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import { classifyRows, countRejects, missingMappedColumns, parseLog, mappingStateHash, previewTokenOf, sha256Text, type MatchContext } from "./import";
import * as repo from "./repo";
import { createMappingSchema, deactivateMappingSchema, importRequestSchema, listBatchesSchema, type ImportRequest } from "./schema";
import { CLOCK_SKEW_TOLERANCE_MS, IMPORT_LIMITS, type DeclaredCoverage, type ImportPreview, type ImportResult, type RejectCode } from "./types";

/**
 * Delivery import and mapping service (Release B9, ADR 0012). ADMIN only, re-authorized inside each transaction. A dry run writes nothing.
 * Apply needs the dry run's preview token, re-validates everything against current data, inserts only validated completed events, and is
 * idempotent: the token is the batch key, a concurrent or repeated apply replays the stored batch. Audit rows carry counts and ids, never log rows.
 */

type Ctx = Pick<StaffContext, "userId">;
type Options = { requestId?: string };
export type DeliveryDeps = { now?: Date };

const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = (what = "Not found.") => new AdminError("NOT_FOUND", what);
const dateMs = (d: string) => Date.parse(`${d}T00:00:00Z`);

function normalizeCoverage(c: ImportRequest["coverage"]): DeclaredCoverage {
  return {
    start: new Date(c.start).toISOString(),
    end: new Date(c.end).toISOString(),
    gaps: c.gaps.map((g) => ({ from: new Date(g.from).toISOString(), to: new Date(g.to).toISOString(), ...(g.note ? { note: g.note } : {}) })).sort((a, b) => a.from.localeCompare(b.from)),
    deviceRefs: [...new Set(c.deviceRefs.map((d) => d.trim()))].sort(),
  };
}

type Prepared = { request: ImportRequest; coverage: DeclaredCoverage; fileSha256: string; lockKey: string; records: Array<Record<string, string> | null> };

function prepare(input: unknown): Prepared {
  const parsed = importRequestSchema.safeParse(input);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const request = parsed.data;
  if (Buffer.byteLength(request.content, "utf8") > IMPORT_LIMITS.maxBytes) throw invalid({ content: `The file is larger than ${IMPORT_LIMITS.maxBytes} bytes.` });
  const log = parseLog(request.format, request.content);
  if (!log.ok) throw invalid({ content: log.message });
  const missing = missingMappedColumns(log, request.mapping);
  if (missing.length) throw invalid({ mapping: `The file has no column named ${missing.map((m) => `"${m}"`).join(", ")}.` });
  const coverage = normalizeCoverage(request.coverage);
  const fileSha256 = sha256Text(request.content);
  return { request, coverage, fileSha256, lockKey: previewTokenOf(fileSha256, request.mapping, coverage, ""), records: log.rows };
}

/** Loads the mappings and bookings the rows can match, then classifies every row. Reads only. */
async function classify(executor: DbExecutor, p: Prepared, nowMs: number) {
  const { mapping } = p.request;
  const devices = await repo.activeDevices(executor, mapping.sourceSystem);
  const creatives = await repo.activeCreatives(executor, mapping.sourceSystem);
  const token = previewTokenOf(p.fileSha256, mapping, p.coverage, mappingStateHash(devices, creatives));
  const placementIds = [...new Set(devices.values())];
  const lines = (await repo.countableLines(executor, placementIds)).map((l) => ({ id: l.id, bookingId: l.bookingId, placementId: l.placementId, startMs: dateMs(l.startDate), endMs: dateMs(l.endDate), bookingStatus: l.bookingStatus }));
  const eventIds = p.records.flatMap((r) => (r && r[mapping.columns.eventId] ? [r[mapping.columns.eventId]!.trim()] : []));
  const existing = await repo.existingEventKeys(executor, mapping.sourceSystem, [...new Set(eventIds)]);
  const gaps = p.coverage.gaps.map((g) => [Date.parse(g.from), Date.parse(g.to)] as const);
  const ctx: MatchContext = { nowMs, devices, creatives, lines, existing, coverage: { startMs: Date.parse(p.coverage.start), endMs: Date.parse(p.coverage.end), gaps } };
  return { rows: classifyRows(p.records, mapping, ctx), devices, lines, token };
}

const rejectRows = (rows: ReturnType<typeof classifyRows>) => rows.flatMap((r) => ("code" in r ? [{ row: r.row, code: r.code }] : []));

function summarize(rows: ReturnType<typeof classifyRows>) {
  const rejected = rejectRows(rows);
  const counts = countRejects(rejected);
  const duplicates = counts.DUPLICATE ?? 0;
  return { rejected, counts, accepted: rows.length - rejected.length, duplicates, otherRejected: rejected.length - duplicates };
}

/** Dry run or apply, by `mode`. Returns the preview, or the applied batch result. */
export async function importDeliveryLog(db: Database, ctx: Ctx, input: unknown, options: Options = {}, deps: DeliveryDeps = {}): Promise<ImportPreview | ImportResult> {
  await assertActiveAdmin(db, ctx);
  const p = prepare(input);
  const now = deps.now ?? new Date();
  if (Date.parse(p.coverage.end) > now.getTime() + CLOCK_SKEW_TOLERANCE_MS) throw invalid({ "coverage.end": "Declared coverage cannot extend into the future." });
  if (p.request.mode === "dry_run") {
    return db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const { rows, token } = await classify(tx, p, now.getTime());
      const s = summarize(rows);
      return {
        mode: "dry_run",
        sourceSystem: p.request.mapping.sourceSystem,
        fileSha256: p.fileSha256,
        rowsParsed: rows.length,
        rowsAccepted: s.accepted,
        rowsDuplicate: s.duplicates,
        rowsRejected: s.otherRejected,
        rejectCounts: s.counts,
        rejectedSamples: s.rejected.slice(0, IMPORT_LIMITS.maxSamples),
        coverage: { start: p.coverage.start, end: p.coverage.end, gaps: p.coverage.gaps.length, devices: p.coverage.deviceRefs },
        previewToken: token,
      } satisfies ImportPreview;
    });
  }
  return db.transaction(async (tx): Promise<ImportResult> => {
    await assertActiveAdmin(tx, ctx);
    await repo.lockBatchKey(tx, p.lockKey);
    const { rows, devices, lines, token } = await classify(tx, p, now.getTime());
    if (p.request.previewToken !== token) throw invalid({ previewToken: "Run a dry run on this exact file, mapping, coverage and device and creative mappings first, then apply with its token. If a mapping changed since the dry run, run it again." });
    const prior = await repo.findBatchByKey(tx, token);
    if (prior) return resultOf(prior, true, 0);

    const batchId = randomUUID();
    const accepted = rows.flatMap((r) => ("event" in r ? [r.event] : []));
    const inserted = await repo.insertEvents(
      tx,
      accepted.map((e) => ({
        sourceSystem: p.request.mapping.sourceSystem,
        deviceRef: e.deviceRef,
        externalEventId: e.externalEventId,
        placementId: e.placementId,
        bookingLineId: e.bookingLineId,
        creativeVersionId: e.creativeVersionId,
        startedAt: e.startedAt,
        completedAt: e.completedAt,
        durationMs: e.durationMs,
        outcome: "COMPLETED" as const,
        ingestionBatchId: batchId,
        validatedAt: now,
      })),
    );
    // A row that another batch inserted between our read and our insert is a duplicate too, never an error.
    const raceDuplicates = accepted.length - inserted;
    const s = summarize(rows);
    const counts = raceDuplicates ? { ...s.counts, DUPLICATE: (s.counts.DUPLICATE ?? 0) + raceDuplicates } : s.counts;

    // Coverage is what the admin declared for the devices in the file (and any extra listed), clipped to each booking line. Never inferred from events.
    const fileDevices = new Set<string>(p.coverage.deviceRefs);
    for (const r of p.records) {
      const ref = r?.[p.request.mapping.columns.deviceRef]?.trim();
      if (ref) fileDevices.add(ref);
    }
    const covStart = Date.parse(p.coverage.start);
    const covEnd = Date.parse(p.coverage.end);
    const coverageRows: Array<{ ingestionBatchId: string; bookingLineId: string; deviceRef: string; coveredFrom: Date; coveredTo: Date }> = [];
    for (const deviceRef of [...fileDevices].sort()) {
      const placementId = devices.get(deviceRef);
      if (!placementId) continue;
      for (const line of lines) {
        if (line.placementId !== placementId) continue;
        const from = Math.max(covStart, line.startMs);
        const to = Math.min(covEnd, line.endMs);
        if (to > from) coverageRows.push({ ingestionBatchId: batchId, bookingLineId: line.id, deviceRef, coveredFrom: new Date(from), coveredTo: new Date(to) });
      }
    }

    const batch = await repo.insertBatch(tx, {
      id: batchId,
      batchKey: token,
      sourceSystem: p.request.mapping.sourceSystem,
      fileSha256: p.fileSha256,
      format: p.request.format,
      mapping: p.request.mapping,
      rowsParsed: rows.length,
      rowsInserted: inserted,
      rowsDuplicate: s.duplicates + raceDuplicates,
      rowsRejected: s.otherRejected,
      rejectCounts: counts,
      coverageStart: new Date(covStart),
      coverageEnd: new Date(covEnd),
      knownGaps: p.coverage.gaps,
      createdBy: ctx.userId,
    });
    if (!batch) {
      // Fail closed: the advisory lock makes this unreachable, and returning a replay here would commit events no batch refers to.
      throw new AdminError("VERSION_CONFLICT", "The import changed while it was applied. Run the dry run again.");
    }
    await repo.insertCoverage(tx, coverageRows);
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "ingestion_batch",
      entityId: batch.id,
      action: "DELIVERY_IMPORT_APPLIED",
      metadata: { sourceSystem: batch.sourceSystem, fileSha256: batch.fileSha256, rowsParsed: batch.rowsParsed, rowsInserted: batch.rowsInserted, rowsDuplicate: batch.rowsDuplicate, rowsRejected: batch.rowsRejected, coverageRows: coverageRows.length },
      requestId: options.requestId,
    });
    return resultOf(batch, false, coverageRows.length);
  });
}

function resultOf(b: repo.BatchRow, replayed: boolean, coverageRows: number): ImportResult {
  return { mode: "apply", replayed, batchId: b.id, sourceSystem: b.sourceSystem, fileSha256: b.fileSha256, rowsParsed: b.rowsParsed, rowsInserted: b.rowsInserted, rowsDuplicate: b.rowsDuplicate, rowsRejected: b.rowsRejected, rejectCounts: b.rejectCounts as ImportResult["rejectCounts"], coverageRows };
}

// ---------------------------------------------------------------- batches and mappings

export type BatchDto = { id: string; sourceSystem: string; fileSha256: string; format: string; rowsParsed: number; rowsInserted: number; rowsDuplicate: number; rowsRejected: number; rejectCounts: Partial<Record<RejectCode, number>>; coverageStart: Date; coverageEnd: Date; knownGaps: unknown; mapping: unknown; createdAt: Date };

export async function listImportBatches(db: Database, ctx: Ctx, input: unknown = {}): Promise<BatchDto[]> {
  const parsed = listBatchesSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const rows = await repo.listBatches(db, parsed.data.limit);
  return rows.map((b) => ({ id: b.id, sourceSystem: b.sourceSystem, fileSha256: b.fileSha256, format: b.format, rowsParsed: b.rowsParsed, rowsInserted: b.rowsInserted, rowsDuplicate: b.rowsDuplicate, rowsRejected: b.rowsRejected, rejectCounts: b.rejectCounts as BatchDto["rejectCounts"], coverageStart: b.coverageStart, coverageEnd: b.coverageEnd, knownGaps: b.knownGaps, mapping: b.mapping, createdAt: b.createdAt }));
}

export type MappingsDto = {
  devices: Array<{ id: string; sourceSystem: string; deviceRef: string; placementId: string; active: boolean; createdAt: Date }>;
  creatives: Array<{ id: string; sourceSystem: string; vendorCreativeId: string; creativeVersionId: string; active: boolean; createdAt: Date }>;
};

export async function listMappings(db: Database, ctx: Ctx): Promise<MappingsDto> {
  await assertActiveAdmin(db, ctx);
  const [devices, creatives] = await Promise.all([repo.listDeviceMaps(db), repo.listCreativeMaps(db)]);
  return {
    devices: devices.map((d) => ({ id: d.id, sourceSystem: d.sourceSystem, deviceRef: d.deviceRef, placementId: d.placementId, active: d.active, createdAt: d.createdAt })),
    creatives: creatives.map((c) => ({ id: c.id, sourceSystem: c.sourceSystem, vendorCreativeId: c.vendorCreativeId, creativeVersionId: c.creativeVersionId, active: c.active, createdAt: c.createdAt })),
  };
}

export async function createMapping(db: Database, ctx: Ctx, input: unknown, options: Options = {}): Promise<{ id: string; kind: "DEVICE" | "CREATIVE" }> {
  const parsed = createMappingSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    let id: string | undefined;
    if (d.kind === "DEVICE") {
      if (!(await repo.placementExists(tx, d.placementId))) throw notFound("Placement not found.");
      id = (await repo.insertDeviceMap(tx, { sourceSystem: d.sourceSystem, deviceRef: d.deviceRef, placementId: d.placementId, createdBy: ctx.userId }))?.id;
    } else {
      if (!(await repo.creativeVersionExists(tx, d.creativeVersionId))) throw notFound("Creative version not found.");
      id = (await repo.insertCreativeMap(tx, { sourceSystem: d.sourceSystem, vendorCreativeId: d.vendorCreativeId, creativeVersionId: d.creativeVersionId, createdBy: ctx.userId }))?.id;
    }
    if (!id) throw invalid({ [d.kind === "DEVICE" ? "deviceRef" : "vendorCreativeId"]: "This identifier already has an active mapping. Deactivate it first." });
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: d.kind === "DEVICE" ? "delivery_device_map" : "delivery_creative_map", entityId: id, action: "DELIVERY_MAPPING_CREATED", metadata: { kind: d.kind, sourceSystem: d.sourceSystem }, requestId: options.requestId });
    return { id, kind: d.kind };
  });
}

export async function deactivateMapping(db: Database, ctx: Ctx, id: string, input: unknown, options: Options = {}): Promise<{ id: string; active: false }> {
  const parsed = deactivateMappingSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const row = parsed.data.kind === "DEVICE" ? await repo.deactivateDeviceMap(tx, id) : await repo.deactivateCreativeMap(tx, id);
    if (!row) throw notFound("Active mapping not found.");
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: parsed.data.kind === "DEVICE" ? "delivery_device_map" : "delivery_creative_map", entityId: id, action: "DELIVERY_MAPPING_DEACTIVATED", metadata: { kind: parsed.data.kind }, requestId: options.requestId });
    return { id, active: false as const };
  });
}
