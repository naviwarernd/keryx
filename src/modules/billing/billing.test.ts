import { describe, expect, it } from "vitest";
import { canMovePayment, derivePaymentStatus, generateInvoiceReference, invoiceSnapshots, normalizeProvider, normalizeReference, referenceFingerprint, refundHeadroom, toSummary } from "./pure";
import { recordAdjustmentSchema, recordPaymentSchema, verifyPaymentSchema } from "./schema";

const status = (total: number, verified: number, adjusted = 0) => derivePaymentStatus({ totalPesewas: BigInt(total), verifiedPesewas: BigInt(verified), adjustedPesewas: BigInt(adjusted) });

describe("derivePaymentStatus (integer pesewas)", () => {
  it.each([
    // total, verified, adjusted, status, outstanding, overpaidBy
    [1000, 0, 0, "UNPAID", 1000, 0],
    [1000, 1, 0, "PARTIAL", 999, 0],
    [1000, 999, 0, "PARTIAL", 1, 0],
    [1000, 1000, 0, "PAID", 0, 0],
    [1000, 1001, 0, "PAID", 0, 1],
    [1000, 1500, 0, "PAID", 0, 500],
    // refunds and credits reduce the net
    [1000, 1000, 1, "PARTIAL", 1, 0],
    [1000, 1000, 400, "PARTIAL", 400, 0],
    [1000, 1500, 500, "PAID", 0, 0],
    [1000, 1500, 400, "PAID", 0, 100],
    [1000, 1000, 1000, "REFUNDED", 1000, 0],
    [1000, 600, 600, "REFUNDED", 1000, 0],
    // a zero total invoice owes nothing
    [0, 0, 0, "PAID", 0, 0],
  ])("total %i verified %i adjusted %i is %s (outstanding %i, overpaid by %i)", (total, verified, adjusted, expected, outstanding, over) => {
    const d = status(total, verified, adjusted);
    expect(d.status).toBe(expected);
    expect(d.outstanding).toBe(BigInt(outstanding));
    expect(d.overpaidBy).toBe(BigInt(over));
    expect(d.overpaid).toBe(over > 0);
    expect(d.net).toBe(BigInt(verified - adjusted));
  });

  it("rejects impossible inputs instead of guessing", () => {
    expect(() => status(1000, 100, 101)).toThrow(RangeError);
    expect(() => derivePaymentStatus({ totalPesewas: -1n, verifiedPesewas: 0n, adjustedPesewas: 0n })).toThrow(RangeError);
  });

  it("handles amounts above 2^53 exactly (bigint, never floats)", () => {
    const big = 9_007_199_254_740_993n;
    const d = derivePaymentStatus({ totalPesewas: big, verifiedPesewas: big - 1n, adjustedPesewas: 0n });
    expect(d.status).toBe("PARTIAL");
    expect(d.outstanding).toBe(1n);
    expect(toSummary({ totalPesewas: big, verifiedPesewas: big, adjustedPesewas: 0n }).netPesewas).toBe("9007199254740993");
  });

  it("the summary carries money as decimal strings and the awaiting count, which never affects the status", () => {
    const s = toSummary({ totalPesewas: 1000n, verifiedPesewas: 0n, adjustedPesewas: 0n, awaitingVerification: 3 });
    expect(s).toMatchObject({ status: "UNPAID", totalPesewas: "1000", outstandingPesewas: "1000", awaitingVerification: 3, overpaid: false });
  });
});

describe("refundHeadroom", () => {
  it("is the lower of the per-payment and per-invoice room, never negative", () => {
    expect(refundHeadroom({ paymentPesewas: 500n, adjustedOnPayment: 0n, verifiedPesewas: 800n, adjustedPesewas: 0n })).toBe(500n);
    expect(refundHeadroom({ paymentPesewas: 500n, adjustedOnPayment: 200n, verifiedPesewas: 800n, adjustedPesewas: 200n })).toBe(300n);
    expect(refundHeadroom({ paymentPesewas: 500n, adjustedOnPayment: 0n, verifiedPesewas: 800n, adjustedPesewas: 700n })).toBe(100n);
    expect(refundHeadroom({ paymentPesewas: 500n, adjustedOnPayment: 500n, verifiedPesewas: 500n, adjustedPesewas: 500n })).toBe(0n);
    expect(refundHeadroom({ paymentPesewas: 500n, adjustedOnPayment: 600n, verifiedPesewas: 500n, adjustedPesewas: 600n })).toBe(0n);
  });
});

describe("reference normalisation", () => {
  it("removes whitespace, upper-cases and folds compatibility forms", () => {
    expect(normalizeReference("  mtn-12 34\t56 ")).toBe("MTN-123456");
    expect(normalizeReference("ａｂｃ１２３")).toBe("ABC123");
    expect(normalizeReference("a b\u00a0c")).toBe("ABC");
  });
  it("is idempotent and always satisfies the database check", () => {
    for (const raw of ["x 1", " Ref/9 ", "ÄÖ ß"]) {
      const n = normalizeReference(raw);
      expect(normalizeReference(n)).toBe(n);
      expect(n).toBe(n.trim().toUpperCase());
    }
  });
  it("normalises providers with single spaces", () => {
    expect(normalizeProvider("  Test   Bank ")).toBe("Test Bank");
  });
  it("fingerprints never contain the reference and mask all but the last 4 characters", () => {
    const fp = referenceFingerprint("MTN-123456789");
    expect(fp.hash).toMatch(/^[0-9a-f]{12}$/);
    expect(fp.tail).toBe("***6789");
    expect(JSON.stringify(fp)).not.toContain("MTN-12345");
    expect(referenceFingerprint("AB").tail).toBe("***");
  });
});

describe("payment transitions", () => {
  it("allows only REPORTED to VERIFIED or REJECTED and VERIFIED to REVERSED", () => {
    expect(canMovePayment("REPORTED", "VERIFIED")).toBe(true);
    expect(canMovePayment("REPORTED", "REJECTED")).toBe(true);
    expect(canMovePayment("VERIFIED", "REVERSED")).toBe(true);
    for (const [from, to] of [["VERIFIED", "REPORTED"], ["VERIFIED", "REJECTED"], ["REPORTED", "REVERSED"], ["REJECTED", "REPORTED"], ["REJECTED", "VERIFIED"], ["REVERSED", "VERIFIED"], ["REVERSED", "REPORTED"], ["REPORTED", "REPORTED"]] as const) {
      expect(canMovePayment(from, to), `${from} to ${to}`).toBe(false);
    }
  });
});

describe("invoice reference and snapshots", () => {
  it("generates INV- references without look-alike characters", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const r = generateInvoiceReference();
      expect(r).toMatch(/^INV-[A-HJ-NP-Z2-9]{8}$/);
      seen.add(r);
    }
    expect(seen.size).toBeGreaterThan(190);
  });
  it("copies the entered amounts and labels only, invents no tax rate", () => {
    const snap = invoiceSnapshots(
      { reference: "Q-1", revision: 2, termsVersion: "t1", contractRef: "C1", acceptedAt: new Date("2030-01-01T00:00:00Z"), acceptanceReceivedAt: null, currency: "GHS", subtotalPesewas: 1000, taxPesewas: 25, totalPesewas: 1025 },
      [
        { id: "l1", taxPesewas: 25, scopeSnapshot: { taxLabel: " Founder levy " } },
        { id: "l2", taxPesewas: 0, scopeSnapshot: {} },
      ],
    );
    expect(snap.taxSnapshot).toMatchObject({ labels: ["Founder levy"], taxPesewas: "25", totalPesewas: "1025", taxStatus: "pending accountant approval" });
    expect(JSON.stringify(snap)).not.toMatch(/rate|percent|%|VAT/i);
    expect(snap.termsSnapshot).toMatchObject({ quoteReference: "Q-1", quoteRevision: 2, termsVersion: "t1", contractRef: "C1" });
  });
});

describe("input schemas", () => {
  const base = { method: "MOMO", provider: "SYNTHETIC-NET", reference: "R1", amountPesewas: 500, currency: "GHS", reportedAt: "2030-06-01T10:00:00Z" };
  it("requires a positive whole pesewa amount and a known method", () => {
    expect(recordPaymentSchema.safeParse(base).success).toBe(true);
    expect(recordPaymentSchema.safeParse({ ...base, amountPesewas: "500" }).success).toBe(true);
    for (const bad of [0, -1, 1.5, "1.5", "abc", null, 1_000_000_000_001]) expect(recordPaymentSchema.safeParse({ ...base, amountPesewas: bad }).success, String(bad)).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, method: "CARD" }).success).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, status: "VERIFIED" }).success).toBe(false);
    expect(recordPaymentSchema.safeParse({ ...base, reportedAt: "yesterday" }).success).toBe(false);
  });
  it("verification needs the explicit confirmation literal and evidence text", () => {
    const ok = { expectedVersion: 1, confirmClearedFunds: true, clearanceRef: "STMT-2030-06-01 line 4" };
    expect(verifyPaymentSchema.safeParse(ok).success).toBe(true);
    expect(verifyPaymentSchema.safeParse({ ...ok, confirmClearedFunds: false }).success).toBe(false);
    expect(verifyPaymentSchema.safeParse({ ...ok, confirmClearedFunds: "true" }).success).toBe(false);
    expect(verifyPaymentSchema.safeParse({ expectedVersion: 1, clearanceRef: "abc" }).success).toBe(false);
    expect(verifyPaymentSchema.safeParse({ ...ok, clearanceRef: "  " }).success).toBe(false);
  });
  it("refunds need a payment, a kind, a positive amount and a reason", () => {
    const ok = { paymentId: "11111111-1111-4111-8111-111111111111", expectedPaymentVersion: 2, kind: "REFUND", amountPesewas: 10, reason: "Client overpaid" };
    expect(recordAdjustmentSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ kind: "CHARGEBACK" }, { amountPesewas: 0 }, { reason: "" }, { paymentId: "x" }]) expect(recordAdjustmentSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
  });
});
