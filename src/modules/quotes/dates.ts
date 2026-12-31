import { isValidDateString, lastDayToExclusive } from "@/modules/inventory/dates";
import { MAX_LINE_DAYS } from "./types";

export { accraToday, exclusiveToLastDay, isValidDateString, lastDayToExclusive } from "@/modules/inventory/dates";

/**
 * Quote line dates are whole local dates (Africa/Accra, UTC+0 all year), half open [start, end): the end
 * date is the first day the line no longer runs. Accra has no daylight saving, so UTC date arithmetic is exact.
 */
const DAY_MS = 86_400_000;
const toMs = (value: string): number => {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};

export type DateRange = { startDate: string; endDate: string };
export type RangeResult = { ok: true; days: number } | { ok: false; reason: string };

/** Validates a half open range: real dates, end after start, at most MAX_LINE_DAYS days. */
export function validateRange(startDate: string, endDate: string): RangeResult {
  if (!isValidDateString(startDate)) return { ok: false, reason: "Use a real start date as YYYY-MM-DD" };
  if (!isValidDateString(endDate)) return { ok: false, reason: "Use a real end date as YYYY-MM-DD" };
  if (endDate <= startDate) return { ok: false, reason: "The end date must be after the start date (the end date is exclusive)" };
  const days = (toMs(endDate) - toMs(startDate)) / DAY_MS;
  if (days > MAX_LINE_DAYS) return { ok: false, reason: `A line can run for at most ${MAX_LINE_DAYS} days` };
  return { ok: true, days };
}

export const rangeDays = (r: DateRange): number => (toMs(r.endDate) - toMs(r.startDate)) / DAY_MS;

/** Half open overlap. Adjacent ranges (one ends the day the other starts) do not overlap. */
export const rangesOverlap = (a: DateRange, b: DateRange): boolean => a.startDate < b.endDate && b.startDate < a.endDate;
export const rangesAdjacent = (a: DateRange, b: DateRange): boolean => a.endDate === b.startDate || b.endDate === a.startDate;

/** The inclusive last day a range runs, for display. */
export const lastDayOf = (r: DateRange): string => {
  const d = new Date(toMs(r.endDate) - DAY_MS);
  return d.toISOString().slice(0, 10);
};
/** Staff enter an inclusive last day; the stored end is last day + 1. */
export const endFromLastDay = lastDayToExclusive;

/** The earliest start and the latest end across lines (the booking window). Null for no lines. */
export function envelope(ranges: readonly DateRange[]): DateRange | null {
  if (ranges.length === 0) return null;
  return {
    startDate: ranges.reduce((m, r) => (r.startDate < m ? r.startDate : m), ranges[0]!.startDate),
    endDate: ranges.reduce((m, r) => (r.endDate > m ? r.endDate : m), ranges[0]!.endDate),
  };
}
