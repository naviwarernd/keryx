import { createHash } from "node:crypto";
import { CLOCK_SKEW_TOLERANCE_MS, IMPORT_LIMITS, type ClassifiedRow, type DeclaredCoverage, type ImportFormat, type ImportMapping, type NormalizedEvent, type RejectCode, type RejectCounts } from "./types";

/**
 * Screen log parsing, mapping and row classification (Release B9, ADR 0012). Pure: no database, clock or logging. Raw log content never leaves
 * this module except as the validated fields of an accepted event; rejected rows are reported by row number and reason code only.
 *
 * The rules are the docs/04 import rules: validate provider device and creative ids, campaign, time and duration; reject unmatched or out-of-schedule
 * rows; keep only unique completed events; never fabricate an event or fill a gap.
 */

export type ParsedLog = { ok: true; columns: string[] | null; rows: Array<Record<string, string> | null> } | { ok: false; code: ParseErrorCode; message: string };
export type ParseErrorCode = "EMPTY" | "TOO_LARGE" | "TOO_MANY_ROWS" | "MALFORMED_CSV" | "MALFORMED_JSON" | "DUPLICATE_HEADER" | "TOO_MANY_COLUMNS" | "FIELD_TOO_LONG" | "MAPPING_COLUMN_MISSING";

const fail = (code: ParseErrorCode, message: string): ParsedLog => ({ ok: false, code, message });

/** RFC 4180 CSV with a leading BOM allowed, CRLF, LF or CR row ends, quoted fields with "" escapes and embedded newlines. Strict: a stray quote is an error. */
export function parseCsv(text: string): ParsedLog {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  let fieldStarted = false;
  const endField = () => {
    row.push(field);
    field = "";
    fieldStarted = false;
  };
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (field.length > IMPORT_LIMITS.maxFieldChars) return fail("FIELD_TOO_LONG", `A field is longer than ${IMPORT_LIMITS.maxFieldChars} characters.`);
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          const next = input[i + 1];
          if (next !== undefined && next !== "," && next !== "\n" && next !== "\r") return fail("MALFORMED_CSV", "A quoted field is followed by unexpected text.");
        }
      } else field += ch;
      continue;
    }
    if (ch === '"') {
      if (fieldStarted) return fail("MALFORMED_CSV", "A quote appears inside an unquoted field.");
      quoted = true;
      fieldStarted = true;
    } else if (ch === ",") endField();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      endField();
      if (!(row.length === 1 && row[0] === "")) records.push(row);
      row = [];
      if (records.length > IMPORT_LIMITS.maxRows + 1) return fail("TOO_MANY_ROWS", `The file has more than ${IMPORT_LIMITS.maxRows} rows.`);
    } else {
      field += ch;
      fieldStarted = true;
    }
  }
  if (quoted) return fail("MALFORMED_CSV", "A quoted field is not closed.");
  if (fieldStarted || row.length > 0) {
    endField();
    if (!(row.length === 1 && row[0] === "")) records.push(row);
  }
  if (records.length === 0) return fail("EMPTY", "The file has no header row.");
  if (records.length - 1 > IMPORT_LIMITS.maxRows) return fail("TOO_MANY_ROWS", `The file has more than ${IMPORT_LIMITS.maxRows} rows.`);
  const header = records[0]!.map((h) => h.trim());
  if (header.length > IMPORT_LIMITS.maxColumns) return fail("TOO_MANY_COLUMNS", `The file has more than ${IMPORT_LIMITS.maxColumns} columns.`);
  if (header.some((h) => h === "")) return fail("MALFORMED_CSV", "A header name is empty.");
  if (new Set(header).size !== header.length) return fail("DUPLICATE_HEADER", "The header row repeats a column name.");
  const rows = records.slice(1).map((r) => (r.length === header.length ? Object.fromEntries(header.map((h, i) => [h, r[i]!])) : null));
  if (rows.length === 0) return fail("EMPTY", "The file has a header row but no data rows.");
  return { ok: true, columns: header, rows };
}

/** A JSON array of flat objects. Nested values and nulls make that row malformed; numbers and booleans are read as their text. */
export function parseJsonLog(text: string): ParsedLog {
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return fail("MALFORMED_JSON", "The file is not valid JSON.");
  }
  if (!Array.isArray(value)) return fail("MALFORMED_JSON", "Expected a JSON array of event objects.");
  if (value.length === 0) return fail("EMPTY", "The file has no events.");
  if (value.length > IMPORT_LIMITS.maxRows) return fail("TOO_MANY_ROWS", `The file has more than ${IMPORT_LIMITS.maxRows} rows.`);
  const rows = value.map((item): Record<string, string> | null => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
    const out: Record<string, string> = {};
    const entries = Object.entries(item as Record<string, unknown>);
    if (entries.length > IMPORT_LIMITS.maxColumns) return null;
    for (const [k, v] of entries) {
      if (typeof v === "string") out[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
      else if (v !== null) return null;
    }
    return out;
  });
  return { ok: true, columns: null, rows };
}

/** Bounded parse of the raw text. The byte limit is enforced here as well as at the route. */
export function parseLog(format: ImportFormat, text: string): ParsedLog {
  if (Buffer.byteLength(text, "utf8") > IMPORT_LIMITS.maxBytes) return fail("TOO_LARGE", `The file is larger than ${IMPORT_LIMITS.maxBytes} bytes.`);
  if (text.trim() === "") return fail("EMPTY", "The file is empty.");
  return format === "CSV" ? parseCsv(text) : parseJsonLog(text);
}

const mappedColumns = (m: ImportMapping): string[] => Object.values(m.columns).filter((c): c is string => typeof c === "string");

/** CSV files must carry every mapped column. Returns the missing names (header names are not sensitive). JSON rows are checked per row instead. */
export function missingMappedColumns(parsed: Extract<ParsedLog, { ok: true }>, mapping: ImportMapping): string[] {
  if (!parsed.columns) return [];
  const have = new Set(parsed.columns);
  return mappedColumns(mapping).filter((c) => !have.has(c));
}

// ---------------------------------------------------------------- time

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;
const MIN_MS = Date.UTC(2000, 0, 1);
const MAX_MS = Date.UTC(2100, 0, 1);

export function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone.length > 0 && zone.length <= 64;
  } catch {
    return false;
  }
}

function zoneOffsetMs(zone: string, atMs: number): number {
  if (zone === "UTC") return 0;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(atMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(atMs / 1000) * 1000;
}

/** Parses one time value to epoch milliseconds, or null when it does not match the declared format or is not a real instant. */
export function parseTime(raw: string, time: ImportMapping["time"]): number | null {
  const value = raw.trim();
  let ms: number | null = null;
  if (time.format === "EPOCH_SECONDS") {
    if (!/^\d{9,11}(\.\d{1,3})?$/.test(value)) return null;
    ms = Math.round(Number(value) * 1000);
  } else if (time.format === "EPOCH_MILLIS") {
    if (!/^\d{12,14}$/.test(value)) return null;
    ms = Number(value);
  } else {
    const m = ISO_RE.exec(value);
    if (!m) return null;
    const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
    const s = m[6] ? Number(m[6]) : 0;
    const frac = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
    const offset = m[8];
    if (time.format === "LOCAL_DATETIME" && offset) return null;
    const guess = Date.UTC(y, mo - 1, d, h, mi, s, frac);
    const check = new Date(guess);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h || check.getUTCMinutes() !== mi || s > 59) return null;
    if (offset && offset.toUpperCase() !== "Z") {
      const sign = offset[0] === "-" ? -1 : 1;
      const digits = offset.slice(1).replace(":", "");
      const oh = Number(digits.slice(0, 2));
      const om = Number(digits.slice(2, 4));
      if (oh > 23 || om > 59) return null;
      ms = guess - sign * (oh * 3_600_000 + om * 60_000);
    } else if (offset) ms = guess;
    else {
      const first = guess - zoneOffsetMs(time.timezone, guess);
      ms = guess - zoneOffsetMs(time.timezone, first);
    }
  }
  return ms !== null && Number.isFinite(ms) && ms >= MIN_MS && ms < MAX_MS ? ms : null;
}

// ---------------------------------------------------------------- row normalization

// Control characters in identifiers are rejected so they cannot reach logs, CSV exports or HTML unnoticed.
const CONTROL = /[\u0000-\u001f\u007f]/;
const identifier = (value: string | undefined): string | null => {
  const v = (value ?? "").trim();
  return v.length === 0 || v.length > 200 || CONTROL.test(v) ? null : v;
};
const MAX_DURATION_MS = 24 * 3_600_000;

export type Normalized = { ok: true; event: NormalizedEvent; creativeRef: string } | { ok: false; code: RejectCode };

/** Shape, outcome, time and clock checks for one record. Matching against bookings is done by classifyRows. */
export function normalizeRecord(record: Record<string, string> | null, mapping: ImportMapping, nowMs: number): Normalized {
  if (!record) return { ok: false, code: "MALFORMED" };
  const c = mapping.columns;
  const externalEventId = identifier(record[c.eventId]);
  const deviceRef = identifier(record[c.deviceRef]);
  const creativeRef = identifier(record[c.creativeRef]);
  if (!externalEventId || !deviceRef || !creativeRef) return { ok: false, code: "MALFORMED" };
  if (c.outcome) {
    const outcome = (record[c.outcome] ?? "").trim().toLowerCase();
    if (!mapping.completedValues.some((v) => v.trim().toLowerCase() === outcome)) return { ok: false, code: "NON_COMPLETED_OUTCOME" };
  }
  const startedAt = parseTime(record[c.startedAt] ?? "", mapping.time);
  if (startedAt === null) return { ok: false, code: "MALFORMED" };
  const unit = mapping.durationUnit === "SECONDS" ? 1000 : 1;
  let durationMs: number | null = null;
  if (c.duration && (record[c.duration] ?? "").trim() !== "") {
    const raw = (record[c.duration] ?? "").trim();
    if (!/^\d{1,7}(\.\d{1,3})?$/.test(raw)) return { ok: false, code: "MALFORMED" };
    durationMs = Math.round(Number(raw) * unit);
  }
  let completedAt: number | null = null;
  if (c.completedAt && (record[c.completedAt] ?? "").trim() !== "") {
    completedAt = parseTime(record[c.completedAt]!, mapping.time);
    if (completedAt === null) return { ok: false, code: "MALFORMED" };
  }
  if (completedAt === null && durationMs === null) return { ok: false, code: "MALFORMED" };
  if (completedAt === null) completedAt = startedAt + durationMs!;
  if (completedAt < startedAt) return { ok: false, code: "CLOCK_SKEW" };
  if (durationMs === null) durationMs = completedAt - startedAt;
  if (durationMs > MAX_DURATION_MS) return { ok: false, code: "MALFORMED" };
  if (startedAt > nowMs + CLOCK_SKEW_TOLERANCE_MS || completedAt > nowMs + CLOCK_SKEW_TOLERANCE_MS) return { ok: false, code: "CLOCK_SKEW" };
  return { ok: true, event: { externalEventId, deviceRef, creativeRef, startedAt: new Date(startedAt), completedAt: new Date(completedAt), durationMs }, creativeRef };
}

// ---------------------------------------------------------------- matching

export type MatchContext = {
  nowMs: number;
  /** Active device mappings of the source system: device ref to placement id. */
  devices: ReadonlyMap<string, string>;
  /** Active creative mappings of the source system: vendor creative id to the version it shows. */
  creatives: ReadonlyMap<string, { creativeVersionId: string; bookingId: string; bookingLineId: string | null; approvedAtMs: number }>;
  /** Booking lines that could receive plays, with their booking status. Dates are Accra dates as UTC midnight milliseconds, end exclusive. */
  lines: ReadonlyArray<{ id: string; bookingId: string; placementId: string; startMs: number; endMs: number; bookingStatus: string }>;
  /** `${deviceRef}\u0000${eventId}` keys already stored for the source system. */
  existing: ReadonlySet<string>;
  coverage: { startMs: number; endMs: number; gaps: ReadonlyArray<readonly [number, number]> };
};

export type MatchedEvent = NormalizedEvent & { placementId: string; bookingLineId: string; creativeVersionId: string };
export type ClassifiedMatch = { row: number; code: RejectCode } | { row: number; event: MatchedEvent };

export const dedupeKey = (deviceRef: string, eventId: string): string => `${deviceRef}\u0000${eventId}`;
const COUNTABLE_BOOKING_STATUSES = new Set(["LIVE", "COMPLETED"]);

export function classifyRows(records: ReadonlyArray<Record<string, string> | null>, mapping: ImportMapping, ctx: MatchContext): ClassifiedMatch[] {
  const seen = new Set<string>();
  return records.map((record, index): ClassifiedMatch => {
    const row = index + 1;
    const n = normalizeRecord(record, mapping, ctx.nowMs);
    if (!n.ok) return { row, code: n.code };
    const e = n.event;
    const placementId = ctx.devices.get(e.deviceRef);
    if (!placementId) return { row, code: "UNKNOWN_DEVICE" };
    const startMs = e.startedAt.getTime();
    const endMs = e.completedAt.getTime();
    const version = ctx.creatives.get(n.creativeRef);
    if (!version || version.approvedAtMs > startMs) return { row, code: "UNKNOWN_CAMPAIGN_OR_CREATIVE" };
    const candidates = ctx.lines.filter((l) => l.bookingId === version.bookingId && l.placementId === placementId && (version.bookingLineId === null || l.id === version.bookingLineId));
    if (candidates.length === 0) return { row, code: "UNKNOWN_CAMPAIGN_OR_CREATIVE" };
    const line = candidates.find((l) => startMs >= l.startMs && endMs <= l.endMs);
    const inCoverage = startMs >= ctx.coverage.startMs && endMs <= ctx.coverage.endMs && !ctx.coverage.gaps.some(([gs, ge]) => startMs < ge && endMs > gs);
    if (!line || !COUNTABLE_BOOKING_STATUSES.has(line.bookingStatus) || !inCoverage) return { row, code: "OUT_OF_WINDOW" };
    const key = dedupeKey(e.deviceRef, e.externalEventId);
    if (ctx.existing.has(key) || seen.has(key)) return { row, code: "DUPLICATE" };
    seen.add(key);
    return { row, event: { ...e, placementId, bookingLineId: line.id, creativeVersionId: version.creativeVersionId } };
  });
}

export function countRejects(rows: ReadonlyArray<{ row: number; code?: RejectCode }>): RejectCounts {
  const out: RejectCounts = {};
  for (const r of rows) if (r.code) out[r.code] = (out[r.code] ?? 0) + 1;
  return out;
}

export type { ClassifiedRow };

// ---------------------------------------------------------------- hashing

export const sha256Text = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Stable hash of the active device and creative mappings an import is classified against. */
export function mappingStateHash(devices: ReadonlyMap<string, string>, creatives: ReadonlyMap<string, unknown>): string {
  return sha256Text(canonical({ devices: [...devices].sort(([a], [b]) => (a < b ? -1 : 1)), creatives: [...creatives].sort(([a], [b]) => (a < b ? -1 : 1)) }));
}

/**
 * The preview token proves that apply sees exactly what the dry run saw: file bytes, mapping, declared coverage and the active device and creative
 * mapping state. It is also the batch key, so applying the same input twice, or at the same time, writes one batch, while fixing a mapping and
 * re-running the same file yields a new token and a new batch (rows already imported are duplicates). It is recomputable by anyone who has the
 * input, so it is a consistency check and not proof that a dry run happened. It carries no authority; the admin session does.
 */
export function previewTokenOf(fileSha256: string, mapping: ImportMapping, coverage: DeclaredCoverage, mappingState: string): string {
  return sha256Text(canonical({ v: 2, fileSha256, mapping, coverage, mappingState }));
}
