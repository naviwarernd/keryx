/**
 * Quote pricing. Every amount is entered by the founder for this quote: nothing here defaults a price, reads a
 * catalog price or calculates tax. Amounts are integer pesewas (GHS). Arithmetic uses bigint, so values that
 * arrive as strings or bigints are exact. Database columns are bigint; JSON carries decimal strings.
 */

/** 10 billion GHS in pesewas. Far above any realistic quote and far below Number.MAX_SAFE_INTEGER. */
export const MAX_PESEWAS = 1_000_000_000_000n;

/** Parses a whole, non-negative amount of pesewas from a safe integer, a bigint or a plain decimal string. Null when invalid. */
export function parsePesewas(value: unknown): bigint | null {
  let n: bigint;
  if (typeof value === "bigint") n = value;
  else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) return null;
    n = BigInt(value);
  } else if (typeof value === "string") {
    if (!/^(0|[1-9][0-9]{0,15})$/.test(value)) return null;
    n = BigInt(value);
  } else return null;
  return n >= 0n && n <= MAX_PESEWAS ? n : null;
}

export type LineAmounts = {
  mediaPesewas: bigint;
  productionPesewas: bigint;
  discountPesewas: bigint;
  taxPesewas: bigint;
};

/** amount = media + production - discount + tax (the quote_line_amounts_check identity). */
export const lineAmount = (l: LineAmounts): bigint => l.mediaPesewas + l.productionPesewas - l.discountPesewas + l.taxPesewas;

export type LineCheck = { ok: true; amount: bigint } | { ok: false; field: string; message: string };

/** Verifies the identity. A stated amount must equal the computed one. A discount cannot exceed media plus production. */
export function checkLineAmounts(l: LineAmounts, stated?: bigint): LineCheck {
  if (l.discountPesewas > l.mediaPesewas + l.productionPesewas) {
    return { ok: false, field: "discountPesewas", message: "The discount cannot be more than media plus production" };
  }
  const amount = lineAmount(l);
  if (stated !== undefined && stated !== amount) {
    return { ok: false, field: "amountPesewas", message: "The amount must equal media + production - discount + tax" };
  }
  return { ok: true, amount };
}

export type QuoteTotals = { subtotalPesewas: bigint; taxPesewas: bigint; totalPesewas: bigint };

/** subtotal = sum of line amounts without tax, tax = sum of line tax, total = subtotal + tax (the quote_amounts_check identity). */
export function quoteTotals(lines: ReadonlyArray<{ amountPesewas: bigint; taxPesewas: bigint }>): QuoteTotals {
  let total = 0n;
  let tax = 0n;
  for (const l of lines) {
    total += l.amountPesewas;
    tax += l.taxPesewas;
  }
  return { subtotalPesewas: total - tax, taxPesewas: tax, totalPesewas: total };
}

/** Database bigint columns are read as JS numbers (safe, bounded by MAX_PESEWAS). Convert at the edge only. */
export const toBig = (value: number | bigint | string): bigint => BigInt(value);
export const toDb = (value: bigint): number => Number(value);
export const toMoney = (value: number | bigint | string): string => BigInt(value).toString();
