import { parseAccraDate } from "@/modules/catalog/dates";

/**
 * Inventory windows are whole local calendar dates (Africa/Accra), half open [from, to): `to` is the
 * first day the unit is NOT active. Staff think in the last active day, so the editor takes an
 * inclusive last day and stores last day + 1. Accra is UTC+0 all year, so UTC date arithmetic is exact.
 */
export const isValidDateString = (value: string): boolean => parseAccraDate(value) !== null;

const DAY_MS = 86_400_000;

function shift(value: string, days: number): string {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive last active day (what the UI shows) to the exclusive stored end date. */
export const lastDayToExclusive = (lastDay: string): string => shift(lastDay, 1);
/** Exclusive stored end date back to the inclusive last active day. */
export const exclusiveToLastDay = (exclusive: string): string => shift(exclusive, -1);

/** The current Accra calendar date for an instant. */
export const accraToday = (now: Date): string => now.toISOString().slice(0, 10);
