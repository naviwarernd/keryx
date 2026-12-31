import { describe, expect, it } from "vitest";
import { QUOTE_STATUSES } from "@/db/schema/commercial";
import { CONDITIONAL_LABEL, conditionalLabel, isLineConditional, isQuoteConditional } from "./conditional";
import { endFromLastDay, envelope, lastDayOf, rangeDays, rangesAdjacent, rangesOverlap, validateRange } from "./dates";
import { checkLineAmounts, lineAmount, MAX_PESEWAS, parsePesewas, quoteTotals, toMoney } from "./pricing";
import { createQuoteSchema, lineInputSchema, linkQuoteSchema, updateQuoteSchema } from "./schema";
import { canAmend, canTransition, isEditable, isTerminal, QUOTE_TRANSITIONS } from "./state-machine";
import { revisionReference } from "./service-pure";

// Synthetic amounts chosen only to exercise arithmetic. They are not rates.
const A = { mediaPesewas: 700n, productionPesewas: 200n, discountPesewas: 100n, taxPesewas: 50n };

describe("pesewas parsing", () => {
  it("accepts safe integers, bigints and decimal strings", () => {
    expect(parsePesewas(0)).toBe(0n);
    expect(parsePesewas(12345)).toBe(12345n);
    expect(parsePesewas(99n)).toBe(99n);
    expect(parsePesewas("999999999999999")).toBeNull();
    expect(parsePesewas("900719925474")).toBe(900719925474n);
    expect(parsePesewas("1000000000000")).toBe(MAX_PESEWAS);
  });
  it("rejects fractions, negatives, signs, padding, exponents, blanks and values above the bound", () => {
    for (const bad of [1.5, -1, "-1", "+1", "01", "1e3", " 1", "", "1.0", "abc", NaN, Infinity, 2 ** 60, "1000000000001", -1n, null, undefined, {}, [], true]) {
      expect(parsePesewas(bad)).toBeNull();
    }
  });
  it("renders money as a decimal string without precision loss", () => {
    expect(toMoney(123)).toBe("123");
    expect(toMoney(900719925474099n)).toBe("900719925474099");
  });
});

describe("line amount identity", () => {
  it("amount = media + production - discount + tax", () => {
    expect(lineAmount(A)).toBe(850n);
    expect(checkLineAmounts(A)).toEqual({ ok: true, amount: 850n });
    expect(checkLineAmounts(A, 850n)).toEqual({ ok: true, amount: 850n });
  });
  it("rejects a stated amount that breaks the identity", () => {
    const r = checkLineAmounts(A, 851n);
    expect(r).toMatchObject({ ok: false, field: "amountPesewas" });
  });
  it("rejects a discount larger than media plus production", () => {
    expect(checkLineAmounts({ ...A, discountPesewas: 901n })).toMatchObject({ ok: false, field: "discountPesewas" });
    expect(checkLineAmounts({ ...A, discountPesewas: 900n })).toMatchObject({ ok: true });
  });
  it("keeps exact arithmetic for very large amounts", () => {
    const big = { mediaPesewas: MAX_PESEWAS, productionPesewas: MAX_PESEWAS, discountPesewas: 1n, taxPesewas: 1n };
    expect(lineAmount(big)).toBe(2n * MAX_PESEWAS);
  });
  it("quote totals: subtotal excludes tax and total = subtotal + tax", () => {
    const t = quoteTotals([
      { amountPesewas: 850n, taxPesewas: 50n },
      { amountPesewas: 400n, taxPesewas: 0n },
    ]);
    expect(t).toEqual({ subtotalPesewas: 1200n, taxPesewas: 50n, totalPesewas: 1250n });
    expect(t.subtotalPesewas + t.taxPesewas).toBe(t.totalPesewas);
    expect(quoteTotals([])).toEqual({ subtotalPesewas: 0n, taxPesewas: 0n, totalPesewas: 0n });
  });
});

describe("date ranges (Africa/Accra, end exclusive)", () => {
  it("validates real dates and a positive span", () => {
    expect(validateRange("2031-01-01", "2031-01-08")).toEqual({ ok: true, days: 7 });
    expect(validateRange("2031-02-30", "2031-03-08").ok).toBe(false);
    expect(validateRange("2031-01-08", "2031-01-08").ok).toBe(false);
    expect(validateRange("2031-01-08", "2031-01-01").ok).toBe(false);
    expect(validateRange("2031-01-01", "2033-01-02").ok).toBe(false);
    expect(validateRange("2031-01-01", "2033-01-01")).toMatchObject({ ok: true, days: 731 });
  });
  it("handles leap days and year ends", () => {
    expect(rangeDays({ startDate: "2032-02-28", endDate: "2032-03-01" })).toBe(2);
    expect(lastDayOf({ startDate: "2031-12-25", endDate: "2032-01-01" })).toBe("2031-12-31");
    expect(endFromLastDay("2031-12-31")).toBe("2032-01-01");
  });
  it("adjacent ranges do not overlap; overlapping and nested ranges do", () => {
    const a = { startDate: "2031-01-01", endDate: "2031-01-08" };
    const adjacent = { startDate: "2031-01-08", endDate: "2031-01-15" };
    expect(rangesOverlap(a, adjacent)).toBe(false);
    expect(rangesAdjacent(a, adjacent)).toBe(true);
    expect(rangesAdjacent(adjacent, a)).toBe(true);
    expect(rangesOverlap(a, { startDate: "2031-01-07", endDate: "2031-01-09" })).toBe(true);
    expect(rangesOverlap(a, { startDate: "2031-01-02", endDate: "2031-01-03" })).toBe(true);
    expect(rangesOverlap(a, { startDate: "2031-01-09", endDate: "2031-01-10" })).toBe(false);
    expect(rangesAdjacent(a, { startDate: "2031-01-09", endDate: "2031-01-10" })).toBe(false);
  });
  it("envelope spans the earliest start to the latest end", () => {
    expect(envelope([])).toBeNull();
    expect(envelope([{ startDate: "2031-02-01", endDate: "2031-02-08" }, { startDate: "2031-01-01", endDate: "2031-01-05" }])).toEqual({ startDate: "2031-01-01", endDate: "2031-02-08" });
  });
});

describe("quote state machine table", () => {
  it("allows exactly the documented transitions", () => {
    const allowed: Array<[string, string]> = [
      ["DRAFT", "SENT"],
      ["DRAFT", "WITHDRAWN"],
      ["SENT", "ACCEPTED"],
      ["SENT", "DECLINED"],
      ["SENT", "EXPIRED"],
      ["SENT", "WITHDRAWN"],
    ];
    for (const from of QUOTE_STATUSES) {
      for (const to of QUOTE_STATUSES) {
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(allowed.some(([f, t]) => f === from && t === to));
      }
    }
  });
  it("terminal statuses never reach ACCEPTED", () => {
    for (const s of ["DECLINED", "EXPIRED", "WITHDRAWN", "ACCEPTED"] as const) {
      expect(isTerminal(s)).toBe(true);
      expect(QUOTE_TRANSITIONS[s]).toEqual([]);
      expect(canTransition(s, "ACCEPTED")).toBe(false);
    }
    expect(canTransition("DRAFT", "ACCEPTED")).toBe(false);
  });
  it("only a draft is editable and only a non-draft can be amended", () => {
    expect(QUOTE_STATUSES.filter(isEditable)).toEqual(["DRAFT"]);
    expect(QUOTE_STATUSES.filter(canAmend)).toEqual(["SENT", "ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN"]);
  });
});

describe("conditional detection", () => {
  it("a prospect line or an ineligible placement is conditional", () => {
    expect(isLineConditional({ placementId: null, eligible: true })).toBe(true);
    expect(isLineConditional({ placementId: "p", eligible: false })).toBe(true);
    expect(isLineConditional({ placementId: "p", eligible: true })).toBe(false);
  });
  it("one conditional line makes the quote conditional; an empty quote is not", () => {
    expect(isQuoteConditional([{ placementId: "a", eligible: true }, { placementId: "b", eligible: false }])).toBe(true);
    expect(isQuoteConditional([{ placementId: "a", eligible: true }])).toBe(false);
    expect(isQuoteConditional([])).toBe(false);
  });
  it("uses the required label", () => {
    expect(CONDITIONAL_LABEL).toBe("subject to approvals and site availability");
    expect(conditionalLabel(true)).toBe(CONDITIONAL_LABEL);
    expect(conditionalLabel(false)).toBeNull();
  });
});

const PLACEMENT = "11111111-1111-4111-8111-111111111111";
const line = {
  placementId: PLACEMENT,
  format: "WALL",
  startDate: "2031-01-01",
  endDate: "2031-01-08",
  quantity: 1,
  unitRatePesewas: "1000",
  mediaPesewas: 1000,
  productionPesewas: 0,
  discountPesewas: 0,
  taxPesewas: 0,
};

describe("input schemas", () => {
  it("parses money from numbers and strings into bigint", () => {
    const r = lineInputSchema.parse({ ...line, mediaPesewas: "1000", amountPesewas: 1000 });
    expect(r.mediaPesewas).toBe(1000n);
    expect(r.amountPesewas).toBe(1000n);
  });
  it("requires every price field: nothing is defaulted", () => {
    for (const k of ["unitRatePesewas", "mediaPesewas", "productionPesewas", "discountPesewas", "taxPesewas"]) {
      const rest = { ...line } as Record<string, unknown>;
      delete rest[k];
      expect(lineInputSchema.safeParse(rest).success, k).toBe(false);
    }
  });
  it("rejects floats, negatives and unknown keys", () => {
    expect(lineInputSchema.safeParse({ ...line, mediaPesewas: 10.5 }).success).toBe(false);
    expect(lineInputSchema.safeParse({ ...line, taxPesewas: -1 }).success).toBe(false);
    expect(lineInputSchema.safeParse({ ...line, price: 1 }).success).toBe(false);
  });
  it("a line without a placement needs a scope note", () => {
    expect(lineInputSchema.safeParse({ ...line, placementId: null }).success).toBe(false);
    expect(lineInputSchema.safeParse({ ...line, placementId: null, scopeNote: "Prospect wall, not yet approved" }).success).toBe(true);
  });
  it("create, update and link bodies are strict", () => {
    expect(createQuoteSchema.safeParse({ organizationId: PLACEMENT }).success).toBe(true);
    expect(createQuoteSchema.safeParse({ organizationId: PLACEMENT, status: "ACCEPTED" }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ organizationId: PLACEMENT, holdDurationHours: 0 }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ organizationId: PLACEMENT, holdDurationHours: 721 }).success).toBe(false);
    expect(createQuoteSchema.safeParse({ organizationId: PLACEMENT, validUntil: "2031-01-01" }).success).toBe(false);
    expect(updateQuoteSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(linkQuoteSchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(linkQuoteSchema.safeParse({ expectedVersion: 1, leadId: null }).success).toBe(true);
  });
});

describe("revision references", () => {
  it("appends and replaces the revision suffix", () => {
    expect(revisionReference("QT-ABCD2345", 2)).toBe("QT-ABCD2345-R2");
    expect(revisionReference("QT-ABCD2345-R2", 3)).toBe("QT-ABCD2345-R3");
  });
});
