import { describe, expect, it } from "vitest";
import { accraDate, calculateStatement, inputHash, maskReference, monthPeriod, shareOf } from "./calculator";
import { createAgreementSchema, recordPayoutSchema } from "./schema";
import type { AgreementInput, BookingInput, CalculatorInput, LineInput, PaymentInput } from "./types";

const SITE = "00000000-0000-4000-8000-000000000001";
const OTHER_SITE = "00000000-0000-4000-8000-000000000002";
const P = { periodStart: "2031-03-01", periodEnd: "2031-04-01" };
const IN = "2031-03-10T09:00:00Z";

const agreement = (over: Partial<AgreementInput> = {}): AgreementInput => ({
  id: "agr-1",
  version: 1,
  shareBps: 2000,
  signedConfirmed: true,
  effectiveFrom: "2031-01-01",
  effectiveTo: null,
  agreementReference: "SYNTHETIC-AGR",
  signedOn: "SYNTHETIC",
  allocationMethod: "SYNTHETIC pro rata",
  ...over,
});

const line = (id: string, over: Partial<LineInput> = {}): LineInput => {
  const base = { id, siteId: SITE, placementId: `pl-${id}`, format: "SCREEN" as const, mediaPesewas: 10_000n, productionPesewas: 0n, discountPesewas: 0n, taxPesewas: 0n, allocationRationale: "SYNTHETIC rationale", ...over };
  const amountPesewas = over.amountPesewas ?? base.mediaPesewas + base.productionPesewas - base.discountPesewas + base.taxPesewas;
  return { ...base, amountPesewas };
};

const pay = (id: string, amount: bigint, over: Partial<PaymentInput> = {}): PaymentInput => ({
  id,
  state: "VERIFIED",
  amountPesewas: amount,
  verifiedAt: IN,
  reference: `REF-SECRET-${id}`,
  adjustments: [],
  ...over,
});

const booking = (lines: LineInput[], payments: PaymentInput[], over: Partial<BookingInput> = {}): BookingInput => ({
  id: "bk-1",
  reference: "BK-SYN-1",
  invoiceId: "inv-1",
  invoiceState: "ISSUED",
  invoiceTotalPesewas: lines.reduce((a, l) => a + l.amountPesewas, 0n),
  lines,
  payments,
  ...over,
});

const run = (bookings: BookingInput[], over: Partial<CalculatorInput> = {}) =>
  calculateStatement({ siteId: SITE, ...P, agreement: agreement(), bookings, ...over });

describe("calculateStatement arithmetic (integer pesewas)", () => {
  it.each([
    // name, media, payments (amounts), expected gross, share bps, expected share
    ["single full payment", 10_000n, [10_000n], 10_000n, 2000, 2000n],
    ["multiple payments", 10_000n, [4_000n, 6_000n], 10_000n, 2000, 2000n],
    ["partial payment", 10_000n, [2_500n], 2_500n, 2000, 500n],
    ["floor rounding on odd amounts", 10_001n, [10_001n], 10_001n, 2000, 2000n],
    ["floor rounding 1 pesewa", 5n, [5n], 5n, 3333, 1n],
    ["share 0", 10_000n, [10_000n], 10_000n, 0, 0n],
    ["share 10000", 10_001n, [10_001n], 10_001n, 10_000, 10_001n],
  ])("%s", (_name, media, payments, gross, bps, share) => {
    const r = run([booking([line("l1", { mediaPesewas: media })], payments.map((a, i) => pay(`p${i}`, a)))], { agreement: agreement({ shareBps: bps }) });
    expect(r.status).toBe("OK");
    expect(r.grossAttributablePesewas).toBe(gross.toString());
    expect(r.shareBasePesewas).toBe(gross.toString());
    expect(r.sharePesewas).toBe(share.toString());
  });

  it("states the rounding rule", () => {
    expect(run([booking([line("l1")], [pay("p1", 10_000n)])]).roundingRule).toMatch(/floor/);
  });

  it("refunds and credits reduce the share base", () => {
    const p = pay("p1", 10_000n, { adjustments: [{ id: "a1", kind: "REFUND", amountPesewas: 1_000n, recordedAt: "2031-03-20T00:00:00Z" }, { id: "a2", kind: "CREDIT", amountPesewas: 500n, recordedAt: "2031-03-21T00:00:00Z" }] });
    const r = run([booking([line("l1")], [p])]);
    expect(r.grossAttributablePesewas).toBe("10000");
    expect(r.deductionsPesewas).toBe("1500");
    expect(r.shareBasePesewas).toBe("8500");
    expect(r.sharePesewas).toBe("1700");
    expect(r.breakdown.filter((b) => b.kind === "DEDUCTION").map((b) => b.adjustmentKind)).toEqual(["REFUND", "CREDIT"]);
  });

  it.each(["REPORTED", "REJECTED", "REVERSED"] as const)("%s payments never enter the arithmetic", (state) => {
    const r = run([booking([line("l1")], [pay("p1", 10_000n, { state, verifiedAt: state === "REPORTED" ? null : IN })])]);
    expect(r.grossAttributablePesewas).toBe("0");
    expect(r.exclusions.map((e) => e.reason)).toContain(`PAYMENT_${state}`);
    expect(r.includedPaymentIds).toEqual([]);
    expect(r.warnings.some((w) => w.code === "PAYMENT_AWAITING_VERIFICATION")).toBe(state === "REPORTED");
  });

  it("excludes tax and production using the founder snapshot, never recomputing tax", () => {
    // media 10000, production 2000, tax 1500 (arbitrary synthetic number), total 13500
    const l = line("l1", { mediaPesewas: 10_000n, productionPesewas: 2_000n, taxPesewas: 1_500n });
    const r = run([booking([l], [pay("p1", 13_500n)])]);
    expect(r.grossAttributablePesewas).toBe("10000");
    expect(r.breakdown[0]?.excludedTaxProductionPesewas).toBe("3500");
    expect(r.exclusions.find((e) => e.reason === "TAX_AND_PRODUCTION")?.amountPesewas).toBe("3500");
  });

  it("applies the discount to media", () => {
    const r = run([booking([line("l1", { mediaPesewas: 10_000n, discountPesewas: 1_000n })], [pay("p1", 9_000n)])]);
    expect(r.grossAttributablePesewas).toBe("9000");
  });

  it("allocates a payment across lines by the quote line amounts and counts only this site's SCREEN lines", () => {
    const lines = [line("l1", { mediaPesewas: 6_000n }), line("l2", { mediaPesewas: 3_000n, siteId: OTHER_SITE }), line("l3", { mediaPesewas: 1_000n, format: "WALL" })];
    const r = run([booking(lines, [pay("p1", 10_000n)])]);
    expect(r.grossAttributablePesewas).toBe("6000");
    expect(r.breakdown).toHaveLength(1);
    expect(r.exclusions.some((e) => e.reason === "WALL_PLACEMENT" && e.lineId === "l3")).toBe(true);
    expect(r.exclusions.some((e) => e.lineId === "l2")).toBe(false);
  });

  it("allocates a partial payment across lines proportionally with floor", () => {
    const lines = [line("l1", { mediaPesewas: 3n }), line("l2", { mediaPesewas: 3n, siteId: OTHER_SITE })];
    const r = run([booking(lines, [pay("p1", 5n)])]);
    expect(r.grossAttributablePesewas).toBe("2"); // floor(5*3/6)
  });

  it("a booking with only other-site lines contributes nothing", () => {
    const r = run([booking([line("l1", { siteId: OTHER_SITE })], [pay("p1", 10_000n)])]);
    expect(r.grossAttributablePesewas).toBe("0");
    expect(r.breakdown).toEqual([]);
    expect(r.exclusions).toEqual([]);
  });

  it("attributes by verified receipt date, not by booking dates", () => {
    const early = pay("p1", 4_000n, { verifiedAt: "2031-02-28T23:59:59Z" });
    const edge = pay("p2", 3_000n, { verifiedAt: "2031-03-01T00:00:00Z" });
    const last = pay("p3", 2_000n, { verifiedAt: "2031-03-31T23:59:59Z" });
    const next = pay("p4", 1_000n, { verifiedAt: "2031-04-01T00:00:00Z" });
    const r = run([booking([line("l1")], [early, edge, last, next])]);
    expect(r.grossAttributablePesewas).toBe("5000");
    expect(r.includedPaymentIds).toEqual(["p2", "p3"]);
    expect(r.exclusions.filter((e) => e.reason === "OUTSIDE_PERIOD").map((e) => e.paymentId)).toEqual(["p1", "p4"]);
  });

  it("a refund reduces the period it was recorded in, even if the payment was earlier", () => {
    const p = pay("p1", 10_000n, { verifiedAt: "2031-02-10T00:00:00Z", adjustments: [{ id: "a1", kind: "REFUND", amountPesewas: 400n, recordedAt: "2031-03-05T00:00:00Z" }] });
    const r = run([booking([line("l1")], [p])]);
    expect(r.grossAttributablePesewas).toBe("0");
    expect(r.deductionsPesewas).toBe("400");
    expect(r.status).toBe("BLOCKED");
    expect(r.blockers.map((b) => b.code)).toContain("NEGATIVE_NET_NEEDS_MANUAL_REVIEW");
    expect(r.sharePesewas).toBeNull();
  });

  it("negative net is blocked for manual review and not floored to zero", () => {
    const p = pay("p1", 1_000n, { adjustments: [{ id: "a1", kind: "REFUND", amountPesewas: 1_000n, recordedAt: IN }] });
    const other = pay("p2", 5_000n, { verifiedAt: "2031-01-05T00:00:00Z", adjustments: [{ id: "a2", kind: "REFUND", amountPesewas: 2_000n, recordedAt: IN }] });
    const r = run([booking([line("l1")], [p, other])]);
    expect(r.shareBasePesewas).toBe("-2000");
    expect(r.blockers.map((b) => b.code)).toEqual(["NEGATIVE_NET_NEEDS_MANUAL_REVIEW"]);
  });

  it("rounds deductions up so a refund is never understated, while receipts still floor", () => {
    // 3 lines of 1 pesewa each, one screen line on this site: line share of a 1 pesewa refund over a 3 pesewa invoice is ceil(1/3) = 1, not 0
    const other = (id: string) => line(id, { siteId: OTHER_SITE, mediaPesewas: 1n });
    const p = pay("p1", 3n, { adjustments: [{ id: "a1", kind: "REFUND", amountPesewas: 1n, recordedAt: IN }] });
    const r = run([booking([line("l1", { mediaPesewas: 1n }), other("l2"), other("l3")], [p])]);
    expect(r.grossAttributablePesewas).toBe("1");
    expect(r.deductionsPesewas).toBe("1");
    expect(r.shareBasePesewas).toBe("0");
    expect(r.sharePesewas).toBe("0");
  });

  it("is safe above Number.MAX_SAFE_INTEGER", () => {
    const big = 9_007_199_254_740_993n * 1000n;
    const r = run([booking([line("l1", { mediaPesewas: big })], [pay("p1", big)])], { agreement: agreement({ shareBps: 3333 }) });
    expect(r.grossAttributablePesewas).toBe(big.toString());
    expect(r.sharePesewas).toBe(((big * 3333n) / 10_000n).toString());
  });

  it("blocks when the invoice total does not match the booking lines", () => {
    const r = run([booking([line("l1")], [pay("p1", 10_000n)], { invoiceTotalPesewas: 12_345n })]);
    expect(r.blockers.map((b) => b.code)).toEqual(["INVOICE_TOTAL_MISMATCH"]);
    expect(r.grossAttributablePesewas).toBe("0");
  });

  it("blocks a verified payment on a void invoice", () => {
    const r = run([booking([line("l1")], [pay("p1", 10_000n)], { invoiceState: "VOID" })]);
    expect(r.blockers.map((b) => b.code)).toEqual(["INVOICE_VOID_WITH_RECEIPTS"]);
  });

  it("warns when a line has no allocation rationale, once per line", () => {
    const l = line("l1", { allocationRationale: null });
    const r = run([booking([l], [pay("p1", 4_000n), pay("p2", 6_000n)])]);
    expect(r.warnings.filter((w) => w.code === "ALLOCATION_RATIONALE_MISSING")).toHaveLength(1);
  });
});

describe("agreement blockers (no default share)", () => {
  const b = () => [booking([line("l1")], [pay("p1", 10_000n)])];
  it("missing agreement blocks and yields no share", () => {
    const r = run(b(), { agreement: null });
    expect(r.blockers.map((x) => x.code)).toEqual(["AGREEMENT_MISSING"]);
    expect(r.shareBps).toBeNull();
    expect(r.sharePesewas).toBeNull();
    expect(r.grossAttributablePesewas).toBe("10000");
  });
  it("unsigned agreement blocks", () => {
    expect(run(b(), { agreement: agreement({ signedConfirmed: false }) }).blockers.map((x) => x.code)).toEqual(["AGREEMENT_UNSIGNED"]);
  });
  it.each([
    ["starts after the period start", { effectiveFrom: "2031-03-02" }],
    ["ended before the period end", { effectiveTo: "2031-03-31" }],
  ])("agreement that %s is not effective", (_n, over) => {
    expect(run(b(), { agreement: agreement(over) }).blockers.map((x) => x.code)).toEqual(["AGREEMENT_NOT_EFFECTIVE"]);
  });
  it("an exclusive end equal to the period end is effective", () => {
    expect(run(b(), { agreement: agreement({ effectiveTo: "2031-04-01" }) }).status).toBe("OK");
  });
  it("rejects an out of range share", () => {
    expect(() => run(b(), { agreement: agreement({ shareBps: 10_001 }) })).toThrow(RangeError);
    expect(() => run(b(), { agreement: agreement({ shareBps: 20.5 }) })).toThrow(RangeError);
    expect(() => shareOf(10n, -1)).toThrow(RangeError);
  });
});

describe("determinism and input hash", () => {
  const input = (): CalculatorInput => ({
    siteId: SITE,
    ...P,
    agreement: agreement(),
    bookings: [booking([line("l1"), line("l2", { mediaPesewas: 500n })], [pay("p1", 5_000n), pay("p2", 3_000n)])],
  });
  it("is deterministic", () => {
    expect(calculateStatement(input())).toEqual(calculateStatement(input()));
  });
  it("hash is independent of array order", () => {
    const a = input();
    const b = input();
    b.bookings[0]!.lines.reverse();
    b.bookings[0]!.payments.reverse();
    expect(inputHash(a)).toBe(inputHash(b));
    expect(inputHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });
  it.each([
    ["payment amount", (i: CalculatorInput) => void (i.bookings[0]!.payments[0]!.amountPesewas += 1n)],
    ["payment state", (i: CalculatorInput) => void (i.bookings[0]!.payments[0]!.state = "REVERSED")],
    ["agreement share", (i: CalculatorInput) => void (i.agreement!.shareBps = 2001)],
    ["agreement removed", (i: CalculatorInput) => void (i.agreement = null)],
    ["adjustment added", (i: CalculatorInput) => void i.bookings[0]!.payments[0]!.adjustments.push({ id: "a", kind: "CREDIT", amountPesewas: 1n, recordedAt: IN })],
    ["line tax", (i: CalculatorInput) => void (i.bookings[0]!.lines[0]!.taxPesewas = 1n)],
  ])("hash changes when %s changes", (_n, mutate) => {
    const a = input();
    const b = input();
    mutate(b);
    expect(inputHash(b)).not.toBe(inputHash(a));
  });
  it("hash ignores the payment reference apart from its masked tail", () => {
    const a = input();
    const b = input();
    b.bookings[0]!.payments[0]!.reference = "OTHER-PREFIX-SECRET-p1";
    expect(inputHash(a)).toBe(inputHash(b));
  });
});

describe("reconciliation masks references", () => {
  it("never outputs a full payment reference", () => {
    const r = run([booking([line("l1")], [pay("p1", 10_000n), pay("p2", 1n, { state: "REJECTED" })])]);
    const json = JSON.stringify(r);
    expect(json).not.toContain("REF-SECRET");
    expect(json).toContain("***");
    expect(maskReference("ABCDEFGH")).toBe("***EFGH");
    expect(maskReference("AB")).toBe("***");
  });
});

describe("period helpers", () => {
  it("builds calendar months", () => {
    expect(monthPeriod("2031-12")).toEqual({ periodStart: "2031-12-01", periodEnd: "2032-01-01" });
    expect(monthPeriod("2031-02")).toEqual({ periodStart: "2031-02-01", periodEnd: "2031-03-01" });
    expect(() => monthPeriod("2031-13")).toThrow(RangeError);
  });
  it("uses the Accra date (UTC+0)", () => {
    expect(accraDate("2031-03-31T23:59:59Z")).toBe("2031-03-31");
    expect(accraDate("2031-04-01T00:00:00.000Z")).toBe("2031-04-01");
  });
  it("rejects a period that is not one calendar month", () => {
    expect(() => run([], { periodEnd: "2031-04-02" })).toThrow(RangeError);
    expect(() => run([], { periodStart: "2031-03-02" })).toThrow(RangeError);
  });
});

describe("input schemas", () => {
  const ok = { shareBps: 2000, effectiveFrom: "2031-01-01", agreementReference: "SYN-1", signedOn: "SYNTHETIC", signedConfirmed: true, allocationMethod: "pro rata" };
  it("requires an explicit share, with no default", () => {
    const rest: Record<string, unknown> = { ...ok };
    delete rest.shareBps;
    expect(createAgreementSchema.safeParse(rest).success).toBe(false);
    expect(createAgreementSchema.safeParse(ok).success).toBe(true);
    expect(createAgreementSchema.safeParse({ ...ok, shareBps: 10_001 }).success).toBe(false);
    expect(createAgreementSchema.safeParse({ ...ok, shareBps: 1.5 }).success).toBe(false);
    expect(createAgreementSchema.safeParse({ ...ok, signedConfirmed: undefined }).success).toBe(false);
    expect(createAgreementSchema.safeParse({ ...ok, effectiveTo: "2031-01-01" }).success).toBe(false);
    expect(createAgreementSchema.safeParse({ ...ok, effectiveFrom: "2031-02-30" }).success).toBe(false);
  });
  it("parses payout amounts as bigint and rejects fractions", () => {
    const base = { expectedVersion: 1, method: "BANK", externalReference: "R1", paidOn: "2031-04-05" };
    expect(recordPayoutSchema.parse({ ...base, amountPesewas: "2000" }).amountPesewas).toBe(2000n);
    expect(recordPayoutSchema.safeParse({ ...base, amountPesewas: 1.5 }).success).toBe(false);
    expect(recordPayoutSchema.safeParse({ ...base, amountPesewas: 0 }).success).toBe(false);
    expect(recordPayoutSchema.safeParse({ ...base, method: "CASH", amountPesewas: 1 }).success).toBe(false);
  });
});
