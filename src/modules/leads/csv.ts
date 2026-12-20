/**
 * CSV helpers. Cells that a spreadsheet could read as a formula (leading = + - @ tab or CR) are
 * prefixed with a single quote so they are shown as text. Output follows RFC 4180 (CRLF rows,
 * quotes doubled, fields with comma, quote, CR or LF quoted).
 *
 * Exception: a strict E.164 number (^\+[0-9]{8,15}$) is kept as plain text so phone columns stay
 * usable. It contains only a plus sign and digits, which no spreadsheet evaluates as a formula.
 * Anything else that starts with + (for example "+1+1" or "+cmd|x") is still neutralized.
 */
const FORMULA_PREFIX = /^[=+\-@\t\r]/;
const SAFE_E164 = /^\+[0-9]{8,15}$/;

export function sanitizeCsvCell(value: string | number | boolean | Date | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = value instanceof Date ? value.toISOString() : String(value);
  return FORMULA_PREFIX.test(text) && !SAFE_E164.test(text) ? `'${text}` : text;
}

export function csvField(value: string | number | boolean | Date | null | undefined): string {
  const text = sanitizeCsvCell(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | boolean | Date | null | undefined>>): string {
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}
