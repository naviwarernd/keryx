import { createHash, randomInt } from "node:crypto";

/** Pure helpers of the hold and confirm engine. No database, no clock: every instant is passed in. */

export const MIN_HOLD_HOURS = 1;
export const MAX_HOLD_HOURS = 720;
const HOUR_MS = 3_600_000;

/** Explicit UTC expiry of a hold: now plus the quote's configured hours. Never computed by the database clock. */
export function holdExpiry(now: Date, hours: number): Date {
  if (!Number.isInteger(hours) || hours < MIN_HOLD_HOURS || hours > MAX_HOLD_HOURS) throw new RangeError("hold duration out of range");
  return new Date(now.getTime() + hours * HOUR_MS);
}

/** A hold is live strictly before its expiry instant. At the instant itself it no longer blocks capacity. */
export const isHoldLive = (expiresAt: Date, now: Date): boolean => expiresAt.getTime() > now.getTime();

/** Idempotency-Key format shared with the public lead form. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_\-:.]{8,128}$/;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** Stable JSON: object keys sorted at every depth, undefined dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/** SHA-256 over the action, the target and the canonical body. The raw body is never stored. */
export function payloadHash(action: string, targetId: string, body: unknown): string {
  return createHash("sha256").update(canonicalJson({ action, targetId, body })).digest("hex");
}

export type LockableLine = { id: string; placementId: string; startDate: string; endDate: string };

/**
 * Deterministic processing order for lines: placement, then start date, end date and id. Every hold
 * transaction takes its inventory locks in this order (placements sorted, units by key), so two holds
 * over the same units can wait on each other but never deadlock.
 */
export function sortLinesForLocking<T extends LockableLine>(lines: readonly T[]): T[] {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...lines].sort((a, b) => cmp(a.placementId, b.placementId) || cmp(a.startDate, b.startDate) || cmp(a.endDate, b.endDate) || cmp(a.id, b.id));
}

export const sortedPlacementIds = (ids: readonly string[]): string[] => [...new Set(ids)].sort();

export type UnitCandidate = { id: string; unitKey: string; activeFrom: string | null; activeTo: string | null };

const keyParts = (key: string): [string, number] => {
  const m = /^([A-Z]+)-(\d+)$/.exec(key);
  return m ? [m[1]!, Number(m[2])] : [key, 0];
};
export const compareUnitKeys = (a: string, b: string): number => {
  const [pa, na] = keyParts(a);
  const [pb, nb] = keyParts(b);
  return pa < pb ? -1 : pa > pb ? 1 : na - nb;
};

/** True when the unit's active window covers the whole half open range. */
export const unitCoversRange = (u: Pick<UnitCandidate, "activeFrom" | "activeTo">, startDate: string, endDate: string): boolean =>
  (u.activeFrom === null || u.activeFrom <= startDate) && (u.activeTo === null || u.activeTo >= endDate);

/**
 * Picks `quantity` free units for one line, lowest unit key first. Returns null when fewer are free
 * (the whole hold then fails). Only the units passed in are considered, so host units never appear.
 */
export function pickUnits(candidates: readonly UnitCandidate[], busy: ReadonlySet<string>, startDate: string, endDate: string, quantity: number): string[] | null {
  const free = candidates
    .filter((u) => !busy.has(u.id) && unitCoversRange(u, startDate, endDate))
    .sort((a, b) => compareUnitKeys(a.unitKey, b.unitKey) || (a.id < b.id ? -1 : 1));
  return free.length >= quantity ? free.slice(0, quantity).map((u) => u.id) : null;
}

/** Postgres error code of a driver error, also when drizzle wraps it. */
export function pgCode(error: unknown): string | undefined {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === "string" ? code : undefined;
}
export function pgConstraint(error: unknown): string | undefined {
  const e = error as { constraint?: unknown; cause?: { constraint?: unknown } } | null;
  const c = e?.constraint ?? e?.cause?.constraint;
  return typeof c === "string" ? c : undefined;
}

/** Errors a hold or confirm transaction may simply run again after. */
export const isRetryableTransactionError = (error: unknown): boolean => {
  const code = pgCode(error);
  return code === "40001" || code === "40P01";
};
/** The exclusion constraint on active reservations (an overlap the capacity check did not see). */
export const isExclusionViolation = (error: unknown): boolean => pgCode(error) === "23P01";

const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** BK- plus 8 random characters without look-alike glyphs. */
export function generateBookingReference(): string {
  let id = "";
  for (let i = 0; i < 8; i++) id += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return `BK-${id}`;
}

export type DateSpan = { startDate: string; endDate: string };

/**
 * Splits one committed half open range at `releaseFrom` for a cancellation. Dates before `releaseFrom` (delivered or elapsed) stay committed
 * and dates from `releaseFrom` on are released. Either part is null when empty. The two parts are adjacent and cover the original exactly.
 */
export function splitCommittedRange(range: DateSpan, releaseFrom: string): { kept: DateSpan | null; released: DateSpan | null } {
  if (range.endDate <= range.startDate) throw new RangeError("range must be positive");
  if (releaseFrom <= range.startDate) return { kept: null, released: { ...range } };
  if (releaseFrom >= range.endDate) return { kept: { ...range }, released: null };
  return { kept: { startDate: range.startDate, endDate: releaseFrom }, released: { startDate: releaseFrom, endDate: range.endDate } };
}
