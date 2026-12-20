/**
 * Readiness expiry dates are calendar dates chosen by staff in Africa/Accra. Accra is UTC+0 all year
 * (no daylight saving), so a date D is valid through 23:59:59.999 on D, which is the same instant in UTC.
 */
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseAccraDate(value: string): Date | null {
  const m = DATE.exec(value);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return new Date(Date.UTC(y, mo - 1, d, 23, 59, 59, 999));
}

/** Formats an expiry instant back to its Accra calendar date. */
export const toAccraDate = (value: Date): string => value.toISOString().slice(0, 10);

/** An approval is expired once its valid-until instant is at or before now. */
export const isExpired = (validUntil: Date | null, now: Date): boolean => validUntil !== null && validUntil.getTime() <= now.getTime();
