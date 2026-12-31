import type { Metric, OperatingWindow, ReportMetrics, VendorAggregate, WallSummary } from "./types";

/**
 * Pure delivery calculator (Release B9, docs/04 "Delivery report formula"). No database, clock or randomness.
 *
 *  scheduled plays   = sum over operating windows of floor(window seconds in the period / actual loop seconds)
 *  completed plays   = unique validated completed events for the booking in the period (counted by the caller)
 *  coverage ratio    = declared log coverage over operating time, averaged over the expected devices
 *  downtime          = documented incident time inside operating time
 *  uptime            = (covered operating seconds minus documented downtime) / contracted operating seconds, never better than PARTIAL
 *  delivery rate     = completed plays / scheduled plays, only when both are KNOWN
 *
 * Every figure carries a status (KNOWN, PARTIAL, UNAVAILABLE) and a plain-language basis. A missing figure is UNAVAILABLE with value null,
 * never 0. Uptime is never derived from missing events, and no figure here is positive evidence that a screen was on, so uptime is never KNOWN. Dates are Africa/Accra calendar dates; Accra is UTC+0 all year, so a date is UTC midnight.
 * There are no audience, viewer, impression or sales figures here, by design.
 */

export type Interval = readonly [number, number];
const DAY_MS = 86_400_000;

export const dateToMs = (date: string): number => Date.parse(`${date}T00:00:00Z`);
/** "HH:MM" to seconds since midnight; "24:00" is allowed as an end time. Null when malformed. */
export function timeToSeconds(value: string): number | null {
  const m = /^([01]\d|2[0-4]):([0-5]\d)$/.exec(value);
  if (!m) return null;
  const s = Number(m[1]) * 3600 + Number(m[2]) * 60;
  return s > 86_400 ? null : s;
}

export function mergeIntervals(list: readonly Interval[]): Interval[] {
  const sorted = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Intersection of two merged interval lists. */
export function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const lo = Math.max(a[i]![0], b[j]![0]);
    const hi = Math.min(a[i]![1], b[j]![1]);
    if (hi > lo) out.push([lo, hi]);
    if (a[i]![1] < b[j]![1]) i++;
    else j++;
  }
  return out;
}

/** a minus b, both merged interval lists. Used to remove declared gaps from declared coverage. */
export function subtractIntervals(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [start, end] of a) {
    let cursor = start;
    for (const [gs, ge] of b) {
      if (ge <= cursor || gs >= end) continue;
      if (gs > cursor) out.push([cursor, gs]);
      cursor = Math.max(cursor, ge);
    }
    if (cursor < end) out.push([cursor, end]);
  }
  return out;
}

export const totalMs = (list: readonly Interval[]): number => list.reduce((n, [a, b]) => n + (b - a), 0);
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const pct = (n: number): string => `${Math.round(n * 10_000) / 100}%`;

/** Daily operating intervals of every window, clipped to the period. Windows are whole dates, end date exclusive. */
function operatingIntervals(window: OperatingWindow, periodStart: number, periodEnd: number): Interval[] {
  const startS = timeToSeconds(window.startTime);
  const endS = timeToSeconds(window.endTime);
  if (startS === null || endS === null || endS <= startS) return [];
  const from = Math.max(dateToMs(window.startDate), periodStart);
  const to = Math.min(dateToMs(window.endDate), periodEnd);
  const out: Interval[] = [];
  for (let day = from; day < to; day += DAY_MS) out.push([day + startS * 1000, day + endS * 1000]);
  return out;
}

export type MetricsInput = {
  periodStart: string;
  periodEnd: string;
  loopSeconds: number | null;
  operatingWindows: OperatingWindow[];
  /** Unique validated completed events for the booking in the period. */
  completedPlays: number;
  /** Declared log coverage per device, gaps already removed. */
  devices: Array<{ deviceRef: string; intervals: Interval[] }>;
  /** Devices mapped to the booking's placements that SHOULD be logging. A device without coverage counts as zero coverage. */
  expectedDevices: string[];
  /** Incident intervals; a null bound means the interval was never recorded. */
  incidents: Array<{ from: number | null; to: number | null }>;
  vendorAggregate: VendorAggregate | null;
};

const unavailable = (unit: Metric["unit"], basis: string): Metric => ({ status: "UNAVAILABLE", value: null, unit, basis });

export function computeMetrics(input: MetricsInput): ReportMetrics {
  const pStart = dateToMs(input.periodStart);
  const pEnd = dateToMs(input.periodEnd);
  if (!(pEnd > pStart)) throw new RangeError("The report period must end after it starts.");
  const windows = input.operatingWindows;
  const hasWindows = windows.length > 0;
  const operating = mergeIntervals(hasWindows ? windows.flatMap((w) => operatingIntervals(w, pStart, pEnd)) : [[pStart, pEnd]]);
  const operatingMs = totalMs(operating);
  const operatingBasis = hasWindows ? "WINDOWS" : "CALENDAR";
  const timeLabel = hasWindows ? "operating time" : "calendar time (no operating windows were entered)";

  // ---- plan
  const contractedSeconds: Metric = hasWindows && operatingMs > 0 ? { status: "KNOWN", value: Math.round(operatingMs / 1000), unit: "seconds", basis: "Sum of the entered operating windows inside the report period." } : unavailable("seconds", hasWindows ? "The entered operating windows do not overlap the report period." : "No operating windows were entered, so contracted seconds are not known.");
  const loop = input.loopSeconds;
  let scheduledPlays: Metric;
  if (!hasWindows || operatingMs === 0) scheduledPlays = unavailable("plays", "Scheduled plays need operating windows inside the period.");
  else if (loop === null || !(loop > 0)) scheduledPlays = unavailable("plays", "The actual loop length was not entered, so scheduled plays are not estimated.");
  else {
    let plays = 0;
    for (const w of windows) plays += Math.floor(totalMs(mergeIntervals(operatingIntervals(w, pStart, pEnd))) / 1000 / loop);
    scheduledPlays = { status: "KNOWN", value: plays, unit: "plays", basis: `Per operating window, floor(window seconds in the period / ${loop} second loop), summed. A plan figure, not a measurement.` };
  }

  // ---- coverage
  const deviceRefs = [...new Set([...input.expectedDevices, ...input.devices.map((d) => d.deviceRef)])];
  const perDeviceMs = deviceRefs.map((ref) => {
    const merged = mergeIntervals(input.devices.filter((d) => d.deviceRef === ref).flatMap((d) => d.intervals));
    return totalMs(intersect(merged, operating));
  });
  const coveredMsSum = perDeviceMs.reduce((n, v) => n + v, 0);
  const fullCoverage = deviceRefs.length > 0 && perDeviceMs.every((v) => v === operatingMs);
  const ratio = deviceRefs.length > 0 && operatingMs > 0 ? coveredMsSum / deviceRefs.length / operatingMs : 0;
  let coverageRatio: Metric;
  if (coveredMsSum === 0) coverageRatio = unavailable("ratio", "No log coverage was declared for this period.");
  else if (fullCoverage) coverageRatio = { status: "KNOWN", value: 1, unit: "ratio", basis: `Declared log coverage spans all ${timeLabel} for ${deviceRefs.length} device${deviceRefs.length === 1 ? "" : "s"}, after removing declared gaps.` };
  else coverageRatio = { status: "PARTIAL", value: round4(ratio), unit: "ratio", basis: `Declared log coverage is ${pct(ratio)} of ${timeLabel} across ${deviceRefs.length} device${deviceRefs.length === 1 ? "" : "s"}. The rest is unknown, not zero.` };

  // ---- completed plays
  const count = input.completedPlays;
  let completedPlays: Metric;
  if (coverageRatio.status === "UNAVAILABLE") completedPlays = unavailable("plays", "Delivery count unavailable. No log data covers this period.");
  else if (coverageRatio.status === "KNOWN") completedPlays = { status: "KNOWN", value: count, unit: "plays", basis: "Unique validated completed plays for this booking in the period. Plays only; not viewers, impressions or sales." };
  else completedPlays = { status: "PARTIAL", value: count, unit: "plays", basis: `At least ${count} validated completed plays. Logs cover ${pct(ratio)} of ${timeLabel}, so the true figure may be higher. Plays only; not viewers, impressions or sales.` };

  // ---- downtime (documented incidents only)
  const documented = input.incidents.filter((i): i is { from: number; to: number } => i.from !== null && i.to !== null && i.to > i.from);
  const undocumented = input.incidents.length - documented.length;
  const incidentIntervals = mergeIntervals(documented.map((i): Interval => [i.from, i.to]));
  const downtimeMs = totalMs(intersect(incidentIntervals, operating));
  const placementNote = "Incidents are recorded per placement, so they include any recorded while other bookings used it.";
  const downtimeSeconds: Metric =
    undocumented > 0
      ? { status: "PARTIAL", value: Math.round(downtimeMs / 1000), unit: "seconds", basis: `Documented incident time inside ${timeLabel}. ${undocumented} incident${undocumented === 1 ? " has" : "s have"} no recorded interval and ${undocumented === 1 ? "is" : "are"} not counted. ${placementNote}` }
      : input.incidents.length === 0
        ? { status: "PARTIAL", value: 0, unit: "seconds", basis: "No incidents were recorded for the placement in this period. Nothing recorded is not proof that nothing happened. Only documented downtime is counted." }
        : { status: "KNOWN", value: Math.round(downtimeMs / 1000), unit: "seconds", basis: `Documented incident time inside ${timeLabel}. ${placementNote}` };

  // ---- unknown time and uptime
  const coveredSeconds = Math.round(coveredMsSum / Math.max(deviceRefs.length, 1) / 1000);
  const contracted = contractedSeconds.value;
  const unknownSeconds: Metric =
    contracted === null
      ? unavailable("seconds", "Unknown time needs known contracted seconds.")
      : { status: "KNOWN", value: Math.max(0, contracted - coveredSeconds), unit: "seconds", basis: "Contracted seconds minus the seconds covered by declared logs. Disclosed, never counted as available or as down." };
  let uptime: Metric;
  if (contracted === null || contracted <= 0) uptime = unavailable("ratio", "Uptime needs known contracted seconds.");
  else if (coverageRatio.status === "UNAVAILABLE") uptime = unavailable("ratio", "Uptime needs declared log coverage. Missing events are never taken as downtime or as uptime.");
  else if (count === 0) uptime = unavailable("ratio", "Logs were declared for this period but contain no completed plays for this booking. Silence is not evidence that the screen was available, so no uptime is shown.");
  else {
    // Incident time is subtracted once, and only where it falls inside the declared coverage; time outside coverage is already unknown.
    const coverageUnion = mergeIntervals(input.devices.flatMap((d) => d.intervals));
    const downInCoverageMs = totalMs(intersect(intersect(incidentIntervals, operating), intersect(coverageUnion, operating)));
    const available = Math.max(0, coveredSeconds - Math.round(downInCoverageMs / 1000));
    uptime = {
      status: "PARTIAL",
      value: round4(available / contracted),
      unit: "ratio",
      basis: `Declared log coverage seconds minus documented incident time, divided by contracted seconds. Logs were declared and hold at least one completed play, but declared coverage is not evidence that the screen was on during those seconds, so this is not a measured uptime. ${unknownSeconds.value ?? 0} seconds are unknown and are not counted as available.`,
    };
  }

  // ---- delivery rate
  let deliveryRate: Metric;
  if (scheduledPlays.status === "KNOWN" && (scheduledPlays.value ?? 0) > 0 && completedPlays.status === "KNOWN") deliveryRate = { status: "KNOWN", value: round4(count / scheduledPlays.value!), unit: "ratio", basis: "Completed plays divided by scheduled plays. Both are known and the logs cover the whole period." };
  else if (completedPlays.status === "PARTIAL") deliveryRate = unavailable("ratio", "Not comparable: log coverage is partial, so completed plays are a lower bound.");
  else if (completedPlays.status === "UNAVAILABLE") deliveryRate = unavailable("ratio", "Delivery count unavailable, so no rate is shown.");
  else deliveryRate = unavailable("ratio", "Not comparable: scheduled plays are not known.");

  const vendor = input.vendorAggregate;
  const vendorAggregatePlays: Metric = vendor ? { status: "KNOWN", value: vendor.plays, unit: "plays", basis: `Vendor-reported aggregate, not independently verified. Method: ${vendor.method}. Coverage: ${vendor.coverageNote}.` } : unavailable("plays", "No vendor aggregate was entered.");

  return { operatingBasis, scheduledPlays, contractedSeconds, completedPlays, coverageRatio, downtimeSeconds, unknownSeconds, uptime, deliveryRate, vendorAggregatePlays };
}

// ---------------------------------------------------------------- wall reports

export type WallInput = {
  periodStart: string;
  periodEnd: string;
  evidence: Array<{ kind: string; capturedAt: number; status: string }>;
  incidents: Array<{ from: number | null; to: number | null; state: string }>;
};

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Wall reports list posting, inspection and removal evidence dates, days covered and incidents. Only ACCEPTED (APPROVED) evidence counts. */
export function summarizeWall(input: WallInput): WallSummary {
  const pStart = dateToMs(input.periodStart);
  const pEnd = dateToMs(input.periodEnd);
  const accepted = input.evidence.filter((e) => e.status === "APPROVED");
  const dates = (kind: string) => accepted.filter((e) => e.kind === kind).map((e) => isoDate(e.capturedAt)).sort();
  const posted = dates("WALL_POSTED")[0] ?? null;
  const removedList = dates("WALL_REMOVED");
  const removed = removedList[removedList.length - 1] ?? null;
  const inspections = [...new Set(dates("WALL_INSPECTION"))];
  let daysCovered: Metric;
  if (!posted) daysCovered = unavailable("days", "No accepted posting evidence yet, so days covered are not stated.");
  else {
    const start = Math.max(dateToMs(posted), pStart);
    const end = removed ? Math.min(dateToMs(removed), pEnd) : pEnd;
    const days = Math.max(0, Math.round((end - start) / DAY_MS));
    daysCovered = removed
      ? { status: "KNOWN", value: days, unit: "days", basis: "From the accepted posting date to the accepted removal date (removal day not counted), inside the report period." }
      : { status: "PARTIAL", value: days, unit: "days", basis: "From the accepted posting date to the end of the report period. No accepted removal evidence yet." };
  }
  return {
    postedOn: posted,
    inspectionDates: inspections,
    removedOn: removed,
    daysCovered,
    incidents: input.incidents.map((i) => ({ from: i.from === null ? null : new Date(i.from).toISOString(), to: i.to === null ? null : new Date(i.to).toISOString(), state: i.state })),
  };
}

const FIGURE_STATUSES: ReadonlySet<unknown> = new Set(["KNOWN", "PARTIAL"]);
const statusAt = (node: unknown, key: string): unknown => {
  if (typeof node !== "object" || node === null) return undefined;
  const metric = (node as Record<string, unknown>)[key];
  return typeof metric === "object" && metric !== null ? (metric as Record<string, unknown>).status : undefined;
};

/**
 * Whether a stored report snapshot states at least one figure: completed plays or log coverage for a screen, days covered for a wall.
 * Reads untrusted JSON and never throws. Any malformed shape, unknown status or all-UNAVAILABLE snapshot returns false, so the B5 gate stays closed.
 */
export function snapshotStatesFigure(snapshot: unknown): boolean {
  if (typeof snapshot !== "object" || snapshot === null) return false;
  const s = snapshot as Record<string, unknown>;
  return [statusAt(s.screen, "completedPlays"), statusAt(s.screen, "coverageRatio"), statusAt(s.wall, "daysCovered")].some((x) => FIGURE_STATUSES.has(x));
}
