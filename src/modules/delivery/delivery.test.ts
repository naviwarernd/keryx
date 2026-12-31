import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyRows, normalizeRecord, parseCsv, parseJsonLog, parseLog, parseTime, previewTokenOf, missingMappedColumns, type MatchContext } from "./import";
import { computeMetrics, dateToMs, snapshotStatesFigure, intersect, mergeIntervals, subtractIntervals, summarizeWall, timeToSeconds, type MetricsInput } from "./metrics";
import { portalCoverage } from "./report";
import { escapeHtml, csvCell, renderReportCsv, renderReportHtml } from "./render";
import { createReportSchema, importRequestSchema, mappingSchema, recordEvidenceSchema } from "./schema";
import { IMPORT_LIMITS, PORTAL_REPORT_KEYS, type ImportMapping, type PortalReportDto, type ReportMetrics, type ReportSnapshot } from "./types";

const mapping: ImportMapping = {
  sourceSystem: "synthetic-cms",
  columns: { eventId: "event_id", deviceRef: "device_id", creativeRef: "creative_id", startedAt: "started_at", duration: "duration_s", outcome: "result" },
  time: { format: "ISO8601", timezone: "UTC" },
  durationUnit: "SECONDS",
  completedValues: ["completed"],
  assumeAllCompleted: false,
};
const NOW = Date.parse("2031-01-07T12:00:00Z");
const row = (o: Partial<Record<string, string>> = {}) => ({ event_id: "E1", device_id: "D1", creative_id: "C1", started_at: "2031-01-02T08:00:00Z", duration_s: "10", result: "completed", ...o }) as Record<string, string>;
const ok = <T extends { ok: boolean }>(v: T): Extract<T, { ok: true }> => {
  if (!v.ok) throw new Error("expected ok");
  return v as Extract<T, { ok: true }>;
};

describe("CSV parser", () => {
  it("parses a plain file, BOM, CRLF and a missing final newline", () => {
    const p = ok(parseCsv("\uFEFFa,b\r\n1,2\r\n3,4"));
    expect(p.columns).toEqual(["a", "b"]);
    expect(p.rows).toEqual([{ a: "1", b: "2" }, { a: "3", b: "4" }]);
  });
  it("handles quotes, escaped quotes, commas and embedded newlines", () => {
    const p = ok(parseCsv('a,b\n"x, ""y""","line1\nline2"\n'));
    expect(p.rows[0]).toEqual({ a: 'x, "y"', b: "line1\nline2" });
  });
  it("keeps formula-looking values as inert text", () => {
    const q = ok(parseCsv('a,b\n"=1+1",@SUM(A1)\n'));
    expect(q.rows[0]).toEqual({ a: "=1+1", b: "@SUM(A1)" });
  });
  it("rejects malformed quoting, duplicate and empty headers, empty input and header-only files", () => {
    expect(parseCsv('a,b\n"x,2\n')).toMatchObject({ ok: false, code: "MALFORMED_CSV" });
    expect(parseCsv('a,b\nx"y,2\n')).toMatchObject({ ok: false, code: "MALFORMED_CSV" });
    expect(parseCsv('a,b\n"x"y,2\n')).toMatchObject({ ok: false, code: "MALFORMED_CSV" });
    expect(parseCsv("a,a\n1,2\n")).toMatchObject({ ok: false, code: "DUPLICATE_HEADER" });
    expect(parseCsv("a,\n1,2\n")).toMatchObject({ ok: false, code: "MALFORMED_CSV" });
    expect(parseCsv("")).toMatchObject({ ok: false, code: "EMPTY" });
    expect(parseCsv("a,b\n")).toMatchObject({ ok: false, code: "EMPTY" });
  });
  it("marks rows with the wrong column count as malformed rows, not a failed file", () => {
    const p = ok(parseCsv("a,b\n1,2\n3\n4,5,6\n"));
    expect(p.rows).toEqual([{ a: "1", b: "2" }, null, null]);
  });
  it("enforces size, row, column and field bounds", () => {
    expect(parseLog("CSV", `a\n${"x".repeat(IMPORT_LIMITS.maxBytes)}`)).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect(parseLog("CSV", `a\n${Array.from({ length: IMPORT_LIMITS.maxRows + 1 }, () => "1").join("\n")}\n`)).toMatchObject({ ok: false, code: "TOO_MANY_ROWS" });
    expect(parseCsv(`${Array.from({ length: IMPORT_LIMITS.maxColumns + 1 }, (_, i) => `c${i}`).join(",")}\n1\n`)).toMatchObject({ ok: false, code: "TOO_MANY_COLUMNS" });
    expect(parseCsv(`a\n${"x".repeat(IMPORT_LIMITS.maxFieldChars + 2)}\n`)).toMatchObject({ ok: false, code: "FIELD_TOO_LONG" });
    expect(parseLog("CSV", "   \n")).toMatchObject({ ok: false, code: "EMPTY" });
  });
  it("reports mapped columns that the header lacks", () => {
    const p = ok(parseCsv("event_id,device_id\n1,2\n"));
    expect(missingMappedColumns(p, mapping).sort()).toEqual(["creative_id", "duration_s", "result", "started_at"]);
  });
});

describe("JSON parser", () => {
  it("reads an array of flat objects and treats numbers as text", () => {
    const p = ok(parseJsonLog(JSON.stringify([{ a: "x", n: 5, t: true, z: null }])));
    expect(p.rows[0]).toEqual({ a: "x", n: "5", t: "true" });
  });
  it("makes nested values and non-objects malformed rows, and rejects non-arrays", () => {
    expect(ok(parseJsonLog(JSON.stringify([{ a: { b: 1 } }, 5, [1]]))).rows).toEqual([null, null, null]);
    expect(parseJsonLog('{"a":1}')).toMatchObject({ ok: false, code: "MALFORMED_JSON" });
    expect(parseJsonLog("not json")).toMatchObject({ ok: false, code: "MALFORMED_JSON" });
    expect(parseJsonLog("[]")).toMatchObject({ ok: false, code: "EMPTY" });
  });
});

describe("time parsing", () => {
  const iso = { format: "ISO8601", timezone: "UTC" } as const;
  it("reads ISO with Z, offsets and fractions", () => {
    expect(parseTime("2031-01-02T08:00:00Z", iso)).toBe(Date.parse("2031-01-02T08:00:00Z"));
    expect(parseTime("2031-01-02T08:00:00+02:00", iso)).toBe(Date.parse("2031-01-02T06:00:00Z"));
    expect(parseTime("2031-01-02T08:00:00.250Z", iso)).toBe(Date.parse("2031-01-02T08:00:00Z") + 250);
    expect(parseTime("2031-01-02 08:00", iso)).toBe(Date.parse("2031-01-02T08:00:00Z"));
  });
  it("uses the declared time zone for local times, including daylight saving", () => {
    expect(parseTime("2031-01-02 08:00:00", { format: "LOCAL_DATETIME", timezone: "Africa/Accra" })).toBe(Date.parse("2031-01-02T08:00:00Z"));
    expect(parseTime("2031-07-01 08:00:00", { format: "LOCAL_DATETIME", timezone: "Europe/London" })).toBe(Date.parse("2031-07-01T07:00:00Z"));
    expect(parseTime("2031-01-01 08:00:00", { format: "LOCAL_DATETIME", timezone: "Europe/London" })).toBe(Date.parse("2031-01-01T08:00:00Z"));
    expect(parseTime("2031-01-02 08:00:00+01:00", { format: "LOCAL_DATETIME", timezone: "UTC" })).toBeNull();
  });
  it("reads epoch seconds and milliseconds", () => {
    expect(parseTime("1924934400", { format: "EPOCH_SECONDS", timezone: "UTC" })).toBe(1924934400000);
    expect(parseTime("1924934400000", { format: "EPOCH_MILLIS", timezone: "UTC" })).toBe(1924934400000);
    expect(parseTime("1924934400000", { format: "EPOCH_SECONDS", timezone: "UTC" })).toBeNull();
  });
  it("rejects bad dates, impossible clock times, bad offsets and out-of-range years", () => {
    for (const bad of ["2031-02-30T08:00:00Z", "2031-13-01T08:00:00Z", "2031-01-02T25:00:00Z", "2031-01-02T08:61:00Z", "2031-01-02T08:00:00+25:00", "yesterday", "", "2031-01-02", "1999-01-01T00:00:00Z", "2101-01-01T00:00:00Z"]) expect(parseTime(bad, iso), bad).toBeNull();
  });
  it("validates time zones in the mapping", () => {
    const base = { ...mapping, completedValues: ["completed"] };
    expect(mappingSchema.safeParse({ ...base, time: { format: "LOCAL_DATETIME", timezone: "Mars/Olympus" } }).success).toBe(false);
    expect(mappingSchema.safeParse({ ...base, time: { format: "LOCAL_DATETIME", timezone: "Africa/Accra" } }).success).toBe(true);
  });
});

describe("mapping validation", () => {
  const good = JSON.parse(JSON.stringify(mapping));
  it("accepts a complete mapping", () => expect(mappingSchema.safeParse(good).success).toBe(true));
  it("needs a completion time or a duration", () => {
    const m = { ...good, columns: { ...good.columns, duration: undefined } };
    expect(mappingSchema.safeParse(m).success).toBe(false);
  });
  it("needs an outcome column or an explicit completed-only statement", () => {
    const noOutcome = { ...good, columns: { ...good.columns, outcome: undefined }, completedValues: [] };
    expect(mappingSchema.safeParse(noOutcome).success).toBe(false);
    expect(mappingSchema.safeParse({ ...noOutcome, assumeAllCompleted: true }).success).toBe(true);
    expect(mappingSchema.safeParse({ ...good, completedValues: [] }).success).toBe(false);
  });
  it("rejects two fields mapped to the same column, unknown keys and a bad source system", () => {
    expect(mappingSchema.safeParse({ ...good, columns: { ...good.columns, deviceRef: "event_id" } }).success).toBe(false);
    expect(mappingSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
    expect(mappingSchema.safeParse({ ...good, sourceSystem: "bad system!" }).success).toBe(false);
  });
  it("validates the request and coverage declaration", () => {
    const req = { mode: "dry_run", format: "CSV", content: "a\n1", mapping: good, coverage: { start: "2031-01-02T00:00:00Z", end: "2031-01-03T00:00:00Z", gaps: [], deviceRefs: [] } };
    expect(importRequestSchema.safeParse(req).success).toBe(true);
    expect(importRequestSchema.safeParse({ ...req, coverage: { ...req.coverage, end: "2031-01-01T00:00:00Z" } }).success).toBe(false);
    expect(importRequestSchema.safeParse({ ...req, coverage: { ...req.coverage, gaps: [{ from: "2031-01-04T00:00:00Z", to: "2031-01-04T01:00:00Z" }] } }).success).toBe(false);
    expect(importRequestSchema.safeParse({ ...req, mode: "run" }).success).toBe(false);
    expect(importRequestSchema.safeParse({ ...req, previewToken: "short" }).success).toBe(false);
  });
  it("makes the preview token depend on file, mapping and coverage", () => {
    const cov = { start: "2031-01-02T00:00:00.000Z", end: "2031-01-03T00:00:00.000Z", gaps: [], deviceRefs: [] };
    const a = previewTokenOf("a".repeat(64), mapping, cov, "m1");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(previewTokenOf("a".repeat(64), { ...mapping }, { ...cov }, "m1")).toBe(a);
    expect(previewTokenOf("b".repeat(64), mapping, cov, "m1")).not.toBe(a);
    expect(previewTokenOf("a".repeat(64), { ...mapping, sourceSystem: "other" }, cov, "m1")).not.toBe(a);
    expect(previewTokenOf("a".repeat(64), mapping, { ...cov, end: "2031-01-04T00:00:00.000Z" }, "m1")).not.toBe(a);
    expect(previewTokenOf("a".repeat(64), mapping, cov, "m2")).not.toBe(a);
  });
});

describe("row classification", () => {
  it("normalizes a good row and derives completion from the duration", () => {
    const n = normalizeRecord(row(), mapping, NOW);
    expect(n).toMatchObject({ ok: true, event: { externalEventId: "E1", deviceRef: "D1", durationMs: 10_000 } });
    if (n.ok) expect(n.event.completedAt.toISOString()).toBe("2031-01-02T08:00:10.000Z");
  });
  it("uses a mapped completion time when present", () => {
    const m: ImportMapping = { ...mapping, columns: { ...mapping.columns, completedAt: "ended_at", duration: undefined } };
    const n = normalizeRecord({ ...row(), ended_at: "2031-01-02T08:00:12Z" }, m, NOW);
    expect(n).toMatchObject({ ok: true, event: { durationMs: 12_000 } });
  });
  it("assigns reason codes", () => {
    expect(normalizeRecord(null, mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ event_id: " " }), mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ device_id: "D\u0007" }), mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ duration_s: "-3" }), mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ duration_s: "ten" }), mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ duration_s: "999999" }), mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ started_at: "garbage" }), mapping, NOW)).toEqual({ ok: false, code: "MALFORMED" });
    expect(normalizeRecord(row({ result: "skipped" }), mapping, NOW)).toEqual({ ok: false, code: "NON_COMPLETED_OUTCOME" });
    expect(normalizeRecord(row({ result: "unheard-of" }), mapping, NOW)).toEqual({ ok: false, code: "NON_COMPLETED_OUTCOME" });
    expect(normalizeRecord(row({ result: " COMPLETED " }), mapping, NOW).ok).toBe(true);
  });
  it("treats a play starting beyond the skew tolerance as CLOCK_SKEW but accepts a small skew", () => {
    expect(normalizeRecord(row({ started_at: "2031-01-07T12:04:00Z", duration_s: "1" }), mapping, NOW).ok).toBe(true);
    expect(normalizeRecord(row({ started_at: "2031-01-07T12:06:00Z" }), mapping, NOW)).toEqual({ ok: false, code: "CLOCK_SKEW" });
    const m: ImportMapping = { ...mapping, columns: { ...mapping.columns, completedAt: "ended_at" } };
    expect(normalizeRecord({ ...row(), ended_at: "2031-01-02T07:59:00Z" }, m, NOW)).toEqual({ ok: false, code: "CLOCK_SKEW" });
  });

  const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
  const ctx = (over: Partial<MatchContext> = {}): MatchContext => ({
    nowMs: NOW,
    devices: new Map([["D1", "P1"]]),
    creatives: new Map([["C1", { creativeVersionId: "V1", bookingId: "B1", bookingLineId: null, approvedAtMs: day("2030-12-20") }]]),
    lines: [{ id: "L1", bookingId: "B1", placementId: "P1", startMs: day("2031-01-01"), endMs: day("2031-01-08"), bookingStatus: "LIVE" }],
    existing: new Set(),
    coverage: { startMs: day("2031-01-02"), endMs: day("2031-01-07"), gaps: [] },
    ...over,
  });
  const codeOf = (r: Record<string, string> | null, c: MatchContext = ctx()) => {
    const [out] = classifyRows([r], mapping, c);
    return out && "code" in out ? out.code : "ACCEPTED";
  };
  it("matches device, creative, booking line and window", () => {
    expect(codeOf(row())).toBe("ACCEPTED");
    expect(codeOf(row({ device_id: "D9" }))).toBe("UNKNOWN_DEVICE");
    expect(codeOf(row({ creative_id: "C9" }))).toBe("UNKNOWN_CAMPAIGN_OR_CREATIVE");
    expect(codeOf(row(), ctx({ creatives: new Map([["C1", { creativeVersionId: "V1", bookingId: "B1", bookingLineId: null, approvedAtMs: day("2031-01-05") }]]) }))).toBe("UNKNOWN_CAMPAIGN_OR_CREATIVE");
    expect(codeOf(row(), ctx({ devices: new Map([["D1", "P2"]]) }))).toBe("UNKNOWN_CAMPAIGN_OR_CREATIVE");
    expect(codeOf(row({ started_at: "2030-12-25T08:00:00Z" }))).toBe("OUT_OF_WINDOW");
    expect(codeOf(row({ started_at: "2031-01-01T08:00:00Z" }))).toBe("OUT_OF_WINDOW");
    expect(codeOf(row(), ctx({ lines: [{ id: "L1", bookingId: "B1", placementId: "P1", startMs: day("2031-01-01"), endMs: day("2031-01-08"), bookingStatus: "SCHEDULED" }] }))).toBe("OUT_OF_WINDOW");
  });
  it("rejects events inside a declared gap", () => {
    const gap = [[Date.parse("2031-01-02T07:00:00Z"), Date.parse("2031-01-02T09:00:00Z")] as const];
    expect(codeOf(row(), ctx({ coverage: { startMs: day("2031-01-02"), endMs: day("2031-01-07"), gaps: gap } }))).toBe("OUT_OF_WINDOW");
  });
  it("flags duplicates against stored events and within the file, keeping the first occurrence", () => {
    expect(codeOf(row(), ctx({ existing: new Set(["D1\u0000E1"]) }))).toBe("DUPLICATE");
    const out = classifyRows([row(), row(), row({ event_id: "E2" })], mapping, ctx());
    expect(out.map((o) => ("code" in o ? o.code : "ACCEPTED"))).toEqual(["ACCEPTED", "DUPLICATE", "ACCEPTED"]);
  });
  it("classifies the synthetic fixture file", () => {
    const text = readFileSync(new URL("../../../tests/fixtures/synthetic-screen-log.csv", import.meta.url), "utf8");
    const parsed = ok(parseLog("CSV", text));
    expect(missingMappedColumns(parsed, mapping)).toEqual([]);
    const out = classifyRows(parsed.rows, mapping, ctx({ devices: new Map([["SYNTH-DEVICE-1", "P1"]]), creatives: new Map([["SYNTH-CREATIVE-A", { creativeVersionId: "V1", bookingId: "B1", bookingLineId: null, approvedAtMs: day("2030-12-20") }]]), coverage: { startMs: day("2031-01-01"), endMs: day("2031-01-08"), gaps: [] } }));
    expect(out.map((o) => ("code" in o ? o.code : "ACCEPTED"))).toEqual(["ACCEPTED", "ACCEPTED", "ACCEPTED", "NON_COMPLETED_OUTCOME", "UNKNOWN_DEVICE", "UNKNOWN_CAMPAIGN_OR_CREATIVE", "OUT_OF_WINDOW", "MALFORMED", "DUPLICATE", "CLOCK_SKEW"]);
  });
});

// ---------------------------------------------------------------- metrics

const FULL_DAY = [{ startDate: "2031-01-01", endDate: "2031-01-31", startTime: "08:00", endTime: "18:00" }];
const day = dateToMs;
const base = (over: Partial<MetricsInput> = {}): MetricsInput => ({
  periodStart: "2031-01-01",
  periodEnd: "2031-01-31",
  loopSeconds: 100,
  operatingWindows: FULL_DAY,
  completedPlays: 0,
  devices: [],
  expectedDevices: ["D1"],
  incidents: [],
  vendorAggregate: null,
  ...over,
});
const fullCoverage = (ref = "D1"): MetricsInput["devices"] => [{ deviceRef: ref, intervals: [[day("2031-01-01"), day("2031-01-31")]] }];

describe("interval helpers", () => {
  it("merges, intersects and subtracts", () => {
    expect(mergeIntervals([[5, 8], [1, 3], [2, 4], [8, 9]])).toEqual([[1, 4], [5, 9]]);
    expect(intersect([[0, 10]], [[2, 4], [6, 12]])).toEqual([[2, 4], [6, 10]]);
    expect(subtractIntervals([[0, 10]], [[2, 4], [8, 20]])).toEqual([[0, 2], [4, 8]]);
    expect(subtractIntervals([[0, 10]], [[0, 10]])).toEqual([]);
    expect(timeToSeconds("24:00")).toBe(86_400);
    expect(timeToSeconds("24:01")).toBeNull();
    expect(timeToSeconds("8:00")).toBeNull();
  });
});

describe("delivery metrics", () => {
  it("reproduces the docs illustration: 10 h x 30 d / 100 s loop = 10,800 scheduled plays (assumptions: uninterrupted, exact loop)", () => {
    const m = computeMetrics(base({ completedPlays: 10_800, devices: fullCoverage() }));
    expect(m.contractedSeconds).toMatchObject({ status: "KNOWN", value: 1_080_000 });
    expect(m.scheduledPlays).toMatchObject({ status: "KNOWN", value: 10_800 });
    expect(m.coverageRatio).toMatchObject({ status: "KNOWN", value: 1 });
    expect(m.completedPlays).toMatchObject({ status: "KNOWN", value: 10_800 });
    expect(m.deliveryRate).toMatchObject({ status: "KNOWN", value: 1 });
    expect(m.uptime).toMatchObject({ status: "PARTIAL", value: 1 });
  });
  it("reproduces the 95% illustration (10,260 plays, 54,000 documented down seconds)", () => {
    // 2.5 documented down hours on each of 6 days is 54,000 s inside operating hours (5% of 1,080,000).
    const downFrom = Date.parse("2031-01-01T08:00:00Z");
    const down = Array.from({ length: 6 }, (_, i) => ({ from: downFrom + i * 86_400_000, to: downFrom + i * 86_400_000 + 9000_000 }));
    const m = computeMetrics(base({ completedPlays: 10_260, devices: fullCoverage(), incidents: down }));
    expect(m.downtimeSeconds).toMatchObject({ status: "KNOWN", value: 54_000 });
    expect(m.downtimeSeconds.basis).toMatch(/other bookings/);
    expect(m.uptime).toMatchObject({ status: "PARTIAL", value: 0.95 });
    expect(m.deliveryRate).toMatchObject({ status: "KNOWN", value: 0.95 });
  });
  it("floors scheduled plays per window and sums windows", () => {
    const m = computeMetrics(base({ loopSeconds: 70, operatingWindows: [{ startDate: "2031-01-01", endDate: "2031-01-03", startTime: "08:00", endTime: "09:00" }, { startDate: "2031-01-03", endDate: "2031-01-04", startTime: "00:00", endTime: "01:00" }] }));
    // 2 days x 3600 s / 70 = floor(102.857) = 102, plus floor(3600 / 70) = 51
    expect(m.scheduledPlays.value).toBe(153);
    expect(m.contractedSeconds.value).toBe(10_800);
  });
  it("clips windows to the report period", () => {
    const m = computeMetrics(base({ periodStart: "2031-01-10", periodEnd: "2031-01-11" }));
    expect(m.contractedSeconds.value).toBe(36_000);
    expect(m.scheduledPlays.value).toBe(360);
  });
  it("never guesses: unknown loop seconds make scheduled plays and the rate unavailable", () => {
    const m = computeMetrics(base({ loopSeconds: null, completedPlays: 500, devices: fullCoverage() }));
    expect(m.scheduledPlays).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(m.completedPlays).toMatchObject({ status: "KNOWN", value: 500 });
    expect(m.deliveryRate).toMatchObject({ status: "UNAVAILABLE", value: null });
  });
  it("shows 'Delivery count unavailable', never 0, when no logs cover the period", () => {
    const m = computeMetrics(base());
    expect(m.completedPlays).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(m.completedPlays.basis).toMatch(/Delivery count unavailable/);
    expect(m.coverageRatio).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(m.uptime).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(m.deliveryRate).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(m.unknownSeconds.value).toBe(1_080_000);
  });
  it("zero events with full declared coverage is a known zero, not unavailable", () => {
    const m = computeMetrics(base({ devices: fullCoverage(), completedPlays: 0 }));
    expect(m.completedPlays).toMatchObject({ status: "KNOWN", value: 0 });
    expect(m.deliveryRate).toMatchObject({ status: "KNOWN", value: 0 });
  });
  it("never reports uptime from silence: full declared coverage, zero events and no incidents", () => {
    const m = computeMetrics(base({ devices: fullCoverage(), completedPlays: 0, incidents: [] }));
    expect(m.uptime).toMatchObject({ status: "UNAVAILABLE", value: null });
    expect(m.downtimeSeconds).toMatchObject({ status: "PARTIAL", value: 0 });
    expect(m.downtimeSeconds.basis).toMatch(/not proof/);
  });
  it("one play with full declared coverage is PARTIAL and the basis says coverage is not evidence of availability", () => {
    const m = computeMetrics(base({ devices: fullCoverage(), completedPlays: 1, incidents: [] }));
    expect(m.uptime.status).toBe("PARTIAL");
    expect(m.uptime.basis).toMatch(/not evidence that the screen was on/);
    expect(m.uptime.basis).not.toMatch(/with completed plays recorded/);
  });
  it("never marks uptime KNOWN, and subtracts incident time that lies outside declared coverage only once", () => {
    const half: MetricsInput["devices"] = [{ deviceRef: "D1", intervals: [[day("2031-01-01"), day("2031-01-16")]] }];
    const outside = { from: Date.parse("2031-01-20T09:00:00Z"), to: Date.parse("2031-01-20T10:00:00Z") };
    const m = computeMetrics(base({ devices: half, completedPlays: 10, incidents: [outside] }));
    expect(m.uptime).toMatchObject({ status: "PARTIAL", value: 0.5 });
  });
  it("partial coverage gives a lower bound and no delivery rate, and discloses unknown time", () => {
    const half: MetricsInput["devices"] = [{ deviceRef: "D1", intervals: [[day("2031-01-01"), day("2031-01-16")]] }];
    const m = computeMetrics(base({ devices: half, completedPlays: 4000 }));
    expect(m.coverageRatio).toMatchObject({ status: "PARTIAL", value: 0.5 });
    expect(m.completedPlays).toMatchObject({ status: "PARTIAL", value: 4000 });
    expect(m.completedPlays.basis).toMatch(/At least 4000/);
    expect(m.deliveryRate).toMatchObject({ status: "UNAVAILABLE" });
    expect(m.unknownSeconds).toMatchObject({ status: "KNOWN", value: 540_000 });
    expect(m.uptime).toMatchObject({ status: "PARTIAL", value: 0.5 });
  });
  it("counts a mapped device with no coverage as zero coverage", () => {
    const m = computeMetrics(base({ expectedDevices: ["D1", "D2"], devices: fullCoverage("D1") }));
    expect(m.coverageRatio).toMatchObject({ status: "PARTIAL", value: 0.5 });
  });
  it("removes coverage that lies outside operating hours from the ratio", () => {
    const night: MetricsInput["devices"] = [{ deviceRef: "D1", intervals: [[day("2031-01-01"), day("2031-01-01") + 8 * 3_600_000]] }];
    expect(computeMetrics(base({ devices: night })).coverageRatio.status).toBe("UNAVAILABLE");
  });
  it("counts only documented incident time inside operating hours and flags incidents without an interval", () => {
    const inHours = { from: Date.parse("2031-01-02T09:00:00Z"), to: Date.parse("2031-01-02T10:30:00Z") };
    const overnight = { from: Date.parse("2031-01-02T19:00:00Z"), to: Date.parse("2031-01-03T07:00:00Z") };
    const k = computeMetrics(base({ devices: fullCoverage(), completedPlays: 5, incidents: [inHours, overnight, { ...inHours }] }));
    expect(k.downtimeSeconds).toMatchObject({ status: "KNOWN", value: 5400 });
    const p = computeMetrics(base({ devices: fullCoverage(), completedPlays: 5, incidents: [inHours, { from: Date.parse("2031-01-05T09:00:00Z"), to: null }] }));
    expect(p.downtimeSeconds).toMatchObject({ status: "PARTIAL", value: 5400 });
    expect(p.uptime.status).toBe("PARTIAL");
  });
  it("without operating windows only calendar coverage is judged and plan figures stay unavailable", () => {
    const m = computeMetrics(base({ operatingWindows: [], devices: fullCoverage(), completedPlays: 12 }));
    expect(m.operatingBasis).toBe("CALENDAR");
    expect(m.coverageRatio.status).toBe("KNOWN");
    expect(m.scheduledPlays.status).toBe("UNAVAILABLE");
    expect(m.contractedSeconds.status).toBe("UNAVAILABLE");
    expect(m.uptime.status).toBe("UNAVAILABLE");
  });
  it("labels a vendor aggregate as such", () => {
    const m = computeMetrics(base({ vendorAggregate: { plays: 321, method: "Vendor dashboard total", coverageNote: "Whole period" } }));
    expect(m.vendorAggregatePlays).toMatchObject({ status: "KNOWN", value: 321 });
    expect(m.vendorAggregatePlays.basis).toMatch(/Vendor-reported aggregate, not independently verified/);
    expect(m.completedPlays.status).toBe("UNAVAILABLE");
  });
  it("rejects an inverted period and rounds ratios to four decimals", () => {
    expect(() => computeMetrics(base({ periodStart: "2031-01-05", periodEnd: "2031-01-05" }))).toThrow(RangeError);
    const m = computeMetrics(base({ loopSeconds: 7, completedPlays: 1, devices: fullCoverage() }));
    expect(String(m.deliveryRate.value).replace(/^0\./, "").length).toBeLessThanOrEqual(4);
  });
  it("has no audience, viewer, impression, reach or sales figure in any metric or snapshot key", () => {
    const m = computeMetrics(base({ devices: fullCoverage() }));
    const forbidden = /view|audience|impression|reach|footfall|sales|conversion|eyeball|demograph/i;
    expect(Object.keys(m).filter((k) => forbidden.test(k))).toEqual([]);
    expect(Object.keys(m)).toEqual(["operatingBasis", "scheduledPlays", "contractedSeconds", "completedPlays", "coverageRatio", "downtimeSeconds", "unknownSeconds", "uptime", "deliveryRate", "vendorAggregatePlays"]);
    for (const k of PORTAL_REPORT_KEYS) expect(forbidden.test(k)).toBe(false);
  });
});

describe("wall summary", () => {
  const ev = (kind: string, date: string, status = "APPROVED") => ({ kind, capturedAt: Date.parse(`${date}T09:00:00Z`), status });
  it("lists accepted evidence dates and counts days covered", () => {
    const w = summarizeWall({ periodStart: "2031-01-01", periodEnd: "2031-01-31", evidence: [ev("WALL_POSTED", "2031-01-03"), ev("WALL_INSPECTION", "2031-01-10"), ev("WALL_INSPECTION", "2031-01-20"), ev("WALL_REMOVED", "2031-01-30")], incidents: [] });
    expect(w).toMatchObject({ postedOn: "2031-01-03", removedOn: "2031-01-30", inspectionDates: ["2031-01-10", "2031-01-20"] });
    expect(w.daysCovered).toMatchObject({ status: "KNOWN", value: 27 });
  });
  it("ignores pending and rejected evidence and marks missing removal as partial", () => {
    const w = summarizeWall({ periodStart: "2031-01-01", periodEnd: "2031-01-11", evidence: [ev("WALL_POSTED", "2031-01-02"), ev("WALL_REMOVED", "2031-01-09", "PENDING"), ev("WALL_INSPECTION", "2031-01-05", "REJECTED")], incidents: [{ from: Date.parse("2031-01-04T00:00:00Z"), to: null, state: "OPEN" }] });
    expect(w.removedOn).toBeNull();
    expect(w.inspectionDates).toEqual([]);
    expect(w.daysCovered).toMatchObject({ status: "PARTIAL", value: 9 });
    expect(w.incidents).toEqual([{ from: "2031-01-04T00:00:00.000Z", to: null, state: "OPEN" }]);
  });
  it("is unavailable, not zero, without accepted posting evidence", () => {
    expect(summarizeWall({ periodStart: "2031-01-01", periodEnd: "2031-01-11", evidence: [], incidents: [] }).daysCovered).toMatchObject({ status: "UNAVAILABLE", value: null });
  });
});

describe("evidence and report request schemas", () => {
  it("evidence needs the rights acknowledgement and a controlled location method and wall kind", () => {
    const e = { assetId: "11111111-1111-4111-8111-111111111111", bookingLineId: "22222222-2222-4222-8222-222222222222", kind: "WALL_POSTED", capturedAt: "2031-01-02T08:00:00Z", locationVerificationMethod: "ON_SITE_VISIT", rightsAcknowledged: true };
    expect(recordEvidenceSchema.safeParse(e).success).toBe(true);
    expect(recordEvidenceSchema.safeParse({ ...e, rightsAcknowledged: false }).success).toBe(false);
    expect(recordEvidenceSchema.safeParse({ ...e, kind: "SCREEN_REPORT" }).success).toBe(false);
    expect(recordEvidenceSchema.safeParse({ ...e, locationVerificationMethod: "trust me" }).success).toBe(false);
  });
  it("report windows must be real, ordered and non-overlapping", () => {
    const r = { periodStart: "2031-01-01", periodEnd: "2031-01-31", loopSeconds: 100, operatingWindows: FULL_DAY };
    expect(createReportSchema.safeParse(r).success).toBe(true);
    expect(createReportSchema.safeParse({ ...r, periodEnd: "2031-01-01" }).success).toBe(false);
    expect(createReportSchema.safeParse({ ...r, operatingWindows: [{ ...FULL_DAY[0]!, endTime: "07:00" }] }).success).toBe(false);
    expect(createReportSchema.safeParse({ ...r, operatingWindows: [FULL_DAY[0]!, { ...FULL_DAY[0]!, startDate: "2031-01-15", endDate: "2031-01-20" }] }).success).toBe(false);
    expect(createReportSchema.safeParse({ ...r, loopSeconds: 0 }).success).toBe(false);
    expect(createReportSchema.safeParse({ ...r, impressions: 5 }).success).toBe(false);
  });
});

describe("report rendering", () => {
  const metrics = computeMetrics(base({ devices: fullCoverage(), completedPlays: 3, vendorAggregate: { plays: 1, method: '<img src=x onerror=alert(1)>', coverageNote: "=cmd|' /C calc'!A0" } }));
  const dto: PortalReportDto = { id: "r1", revision: 2, current: true, periodStart: "2031-01-01", periodEnd: "2031-01-31", generatedAt: "2031-02-01T00:00:00.000Z", publishedAt: "2031-02-01T00:00:00.000Z", sourceCoverage: {}, snapshot: { schemaVersion: 1, kind: "SCREEN", inputs: { loopSeconds: 100, operatingWindows: FULL_DAY, vendorAggregate: null }, screen: metrics as ReportMetrics, wall: null, notes: ['<script>alert("n")</script>'] } };
  it("escapes HTML and neutralizes CSV formulas", () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
    const html = renderReportHtml(dto, "<B-1>");
    expect(html).not.toMatch(/<script|<img/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;B-1&gt;");
    expect(csvCell("=1+1")).toBe(`"'=1+1"`);
    expect(csvCell("+1")).toBe(`"'+1"`);
    expect(csvCell("-1")).toBe(`"'-1"`);
    expect(csvCell("@x")).toBe(`"'@x"`);
    expect(csvCell('a"b,c')).toBe('"a""b,c"');
    const csv = renderReportCsv(dto, "=SUM(1)");
    expect(csv).toContain(`"'=SUM(1)"`);
    expect(csv).not.toContain(`"=SUM(1)"`);
    expect(csv.split("\r\n").every((l) => l === "" || l.startsWith('"'))).toBe(true);
  });
  it("says the report does not measure audience", () => {
    expect(renderReportHtml(dto, "B-1")).toMatch(/does not measure viewers, impressions, reach or sales/);
  });
});

describe("portal coverage projection", () => {
  it("counts distinct files and distinct gaps after a re-import of the same file", () => {
    const gap = { from: "2031-01-02T00:00:00.000Z", to: "2031-01-03T00:00:00.000Z" };
    const out = portalCoverage({ batches: [{ fileSha256: "a", gaps: [gap] }, { fileSha256: "a", gaps: [gap] }, { fileSha256: "b", gaps: [] }], expectedDeviceCount: 1, devicesWithCoverageCount: 1 }) as { importCount: number; gaps: unknown[] };
    expect(out.importCount).toBe(2);
    expect(out.gaps).toEqual([gap]);
  });
});

describe("report snapshot shape read by the B5 gate", () => {
  it("keeps the field names hasPublishedReport reads", () => {
    const m = computeMetrics(base({ devices: fullCoverage(), completedPlays: 1, incidents: [] }));
    const snap: Pick<ReportSnapshot, "screen" | "wall"> = { screen: m as ReportMetrics, wall: null };
    expect(snap.screen?.completedPlays.status).toBeDefined();
    expect(snap.screen?.coverageRatio.status).toBeDefined();
    const wall = summarizeWall as unknown;
    expect(typeof wall).toBe("function");
  });
});

describe("snapshotStatesFigure (read by hasPublishedReport)", () => {
  const m = (status: unknown) => ({ status });
  const screen = (plays: unknown, cov: unknown) => ({ screen: { completedPlays: m(plays), coverageRatio: m(cov) }, wall: null });
  it("qualifies when one figure is KNOWN or PARTIAL", () => {
    expect(snapshotStatesFigure(screen("KNOWN", "UNAVAILABLE"))).toBe(true);
    expect(snapshotStatesFigure(screen("UNAVAILABLE", "PARTIAL"))).toBe(true);
    expect(snapshotStatesFigure({ screen: null, wall: { daysCovered: m("KNOWN") } })).toBe(true);
  });
  it("does not qualify when every figure is UNAVAILABLE", () => {
    expect(snapshotStatesFigure(screen("UNAVAILABLE", "UNAVAILABLE"))).toBe(false);
    expect(snapshotStatesFigure({ screen: null, wall: { daysCovered: m("UNAVAILABLE") } })).toBe(false);
  });
  it("fails closed and never throws on malformed shapes", () => {
    const bad: unknown[] = [null, undefined, 1, "x", [], {}, { screen: null }, { screen: 5 }, { screen: {} }, { screen: { completedPlays: null } }, { screen: { completedPlays: "KNOWN" } },
      { screen: { completedPlays: {} } }, { screen: { coverageRatio: 7 } }, { wall: { daysCovered: [] } }, { wall: "KNOWN" }, screen("known", "OTHER"), screen(1, true), screen(null, undefined)];
    for (const b of bad) expect(() => snapshotStatesFigure(b)).not.toThrow();
    for (const b of bad) expect(snapshotStatesFigure(b)).toBe(false);
  });
});
