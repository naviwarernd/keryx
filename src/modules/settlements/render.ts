import { escapeHtml } from "@/modules/delivery/render";
import { toCsv } from "@/modules/leads/csv";
import type { SettlementDetail } from "./types";

/**
 * Self-contained downloads of a host statement (Release B10): printable HTML and CSV. No PDF dependency, no script, no external resource.
 * Every value is escaped for its context and CSV cells a spreadsheet could read as a formula are neutralized. Payment references appear masked (last 4).
 * Hosts appear only by the site name stored in the database. Nothing here states or implies that money was moved by this system.
 */
export const MANUAL_NOTICE = "Prepared manually; no transfer is made by this system";

/** Whole pesewas as `GHS 12.34`. Integer arithmetic on a decimal string, no floating point. */
export function formatGhs(pesewas: string): string {
  const negative = pesewas.startsWith("-");
  const digits = negative ? pesewas.slice(1) : pesewas;
  const padded = digits.padStart(3, "0");
  return `${negative ? "-" : ""}GHS ${padded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${padded.slice(-2)}`;
}

const label = (d: SettlementDetail): string => `${d.settlement.siteName ?? d.snapshot?.site.internalName ?? "Site"} ${d.settlement.periodStart.slice(0, 7)} revision ${d.settlement.revision}`;

export function statementFilename(d: SettlementDetail, format: "html" | "csv"): string {
  return `host-statement-${d.settlement.periodStart.slice(0, 7)}-r${d.settlement.revision}-${d.settlement.id.slice(0, 8)}.${format}`;
}

export function renderStatementCsv(d: SettlementDetail): string {
  const s = d.settlement;
  const calc = d.snapshot?.calculation;
  const rows: Array<Array<string | number | null>> = [
    ["Statement", "Notice", MANUAL_NOTICE, ""],
    ["Statement", "Site", s.siteName ?? "", ""],
    ["Statement", "Period start", s.periodStart, ""],
    ["Statement", "Period end (exclusive)", s.periodEnd, ""],
    ["Statement", "Revision", s.revision, ""],
    ["Statement", "Status", s.status, ""],
    ["Agreement", "Share (basis points)", s.shareBps, ""],
    ["Agreement", "Reference", d.agreement?.agreementReference ?? "", ""],
    ["Agreement", "Signed on (as entered)", d.agreement?.signedOn ?? "", ""],
    ["Agreement", "Allocation method", s.allocationMethod, ""],
    ["Totals", "Gross attributable receipts", "", calc?.grossAttributablePesewas ?? ""],
    ["Totals", "Deductions (refunds and credits)", "", calc?.deductionsPesewas ?? ""],
    ["Totals", "Share base", "", s.attributableReceiptsPesewas],
    ["Totals", "Host share", calc?.roundingRule ?? "", s.amountDuePesewas],
    ...(BigInt(d.previouslyPaidPesewas) > 0n ? [["Totals", "Already paid on earlier revisions", "", d.previouslyPaidPesewas], ["Totals", "Net remaining to pay", "", d.netRemainingPesewas]] as Array<Array<string | number | null>> : []),
  ];
  for (const r of calc?.breakdown ?? []) {
    rows.push([r.kind === "RECEIPT" ? "Receipt" : "Deduction", `${r.bookingReference} ${r.paymentReference}`, `${r.attributedOn} line ${r.lineId}${r.adjustmentKind ? ` ${r.adjustmentKind}` : ""}`, r.attributablePesewas]);
  }
  for (const e of calc?.exclusions ?? []) rows.push(["Exclusion", e.reason, `${e.bookingId}${e.paymentReference ? ` ${e.paymentReference}` : ""}`, e.amountPesewas ?? ""]);
  for (const b of calc?.blockers ?? []) rows.push(["Blocker", b.code, b.message, ""]);
  for (const w of calc?.warnings ?? []) rows.push(["Warning", w.code, w.message, ""]);
  for (const r of d.snapshot?.reports ?? []) rows.push(["Delivery report", r.bookingReference, `${r.source}: ${r.message}`, ""]);
  if (d.payout) {
    rows.push(["Payout (manual record)", d.payout.method, `${d.payout.externalReferenceMasked} paid on ${d.payout.paidOn}${d.payout.partialReason ? ` partial: ${d.payout.partialReason}` : ""}`, d.payout.amountPesewas]);
  }
  return toCsv(["Section", "Item", "Detail", "Amount (pesewas)"], rows);
}

const money = (p: string): string => `${escapeHtml(formatGhs(p))} <span class="p">(${escapeHtml(p)} pesewas)</span>`;

export function renderStatementHtml(d: SettlementDetail): string {
  const s = d.settlement;
  const calc = d.snapshot?.calculation;
  const e = escapeHtml;
  const rows = (calc?.breakdown ?? [])
    .map((r) => `<tr><td>${e(r.kind === "RECEIPT" ? "Receipt" : r.adjustmentKind ?? "Deduction")}</td><td>${e(r.bookingReference)}</td><td>${e(r.paymentReference)}</td><td>${e(r.attributedOn)}</td><td class="n">${money(r.attributablePesewas)}</td></tr>`)
    .join("");
  const exclusions = (calc?.exclusions ?? []).map((x) => `<tr><td>${e(x.reason)}</td><td>${e(x.paymentReference ?? "")}</td><td class="n">${x.amountPesewas === null ? "" : money(x.amountPesewas)}</td></tr>`).join("");
  const reports = (d.snapshot?.reports ?? []).map((r) => `<tr><td>${e(r.bookingReference)}</td><td>${e(r.source === "MODULE" ? "Published report" : r.source === "EXCEPTION" ? "Admin exception" : "None")}</td><td>${e(r.message)}</td></tr>`).join("");
  const notes = [...(calc?.blockers ?? []).map((b) => `Blocker: ${b.message}`), ...(calc?.warnings ?? []).map((w) => `Warning: ${w.message}`)].map((n) => `<li>${e(n)}</li>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${e(`Host statement ${label(d)}`)}</title>
<meta name="robots" content="noindex">
<style>body{font:14px/1.45 system-ui,sans-serif;margin:2rem auto;max-width:56rem;padding:0 1rem;color:#111}h1{font-size:1.4rem}h2{font-size:1.05rem;margin-top:1.6rem}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:.3rem .5rem;text-align:left;vertical-align:top}td.n{text-align:right}.p{color:#555;font-size:.85em}.note{border:1px solid #111;padding:.5rem .75rem;margin:1rem 0}@media print{body{margin:0}}</style></head>
<body>
<h1>Host statement: ${e(s.siteName ?? "")}</h1>
<p>${e(`Period ${s.periodStart} to ${s.periodEnd} (end excluded), revision ${s.revision}, status ${s.status}`)}${s.status === "DRAFT" ? " (draft, not approved)" : ""}</p>
<p class="note">${e(MANUAL_NOTICE)}.</p>
<h2>Agreement used</h2>
<p>${e(`Share ${s.shareBps} basis points. Reference: ${d.agreement?.agreementReference ?? "none"}. Signed on (as entered): ${d.agreement?.signedOn ?? "none"}. Allocation method: ${s.allocationMethod}.`)}</p>
<h2>Totals</h2>
<table><tbody>
<tr><th scope="row">Gross attributable receipts</th><td class="n">${calc ? money(calc.grossAttributablePesewas) : ""}</td></tr>
<tr><th scope="row">Deductions (refunds and credits)</th><td class="n">${calc ? money(calc.deductionsPesewas) : ""}</td></tr>
<tr><th scope="row">Share base</th><td class="n">${money(s.attributableReceiptsPesewas)}</td></tr>
<tr><th scope="row">Host share</th><td class="n">${money(s.amountDuePesewas)}</td></tr>
${BigInt(d.previouslyPaidPesewas) > 0n ? `<tr><th scope="row">Already paid on earlier revisions</th><td class="n">${money(d.previouslyPaidPesewas)}</td></tr>
<tr><th scope="row">Net remaining to pay</th><td class="n">${money(d.netRemainingPesewas)}</td></tr>
` : ""}</tbody></table>
<p class="p">${e(calc?.roundingRule ?? "")} Tax and production are excluded using the amounts entered on the quote.</p>
<h2>Included receipts and deductions</h2>
<table><thead><tr><th>Type</th><th>Booking</th><th>Payment reference (last 4)</th><th>Attributed on</th><th>Attributable media</th></tr></thead><tbody>${rows || '<tr><td colspan="5">None</td></tr>'}</tbody></table>
<h2>Exclusions</h2>
<table><thead><tr><th>Reason</th><th>Payment reference (last 4)</th><th>Amount</th></tr></thead><tbody>${exclusions || '<tr><td colspan="3">None</td></tr>'}</tbody></table>
${notes ? `<h2>Blockers and warnings</h2><ul>${notes}</ul>` : ""}
<h2>Delivery report reconciliation</h2>
<p class="p">Read only. Delivery counts are never used in the arithmetic above.</p>
<table><thead><tr><th>Booking</th><th>Evidence</th><th>Detail</th></tr></thead><tbody>${reports || '<tr><td colspan="3">None</td></tr>'}</tbody></table>
${d.payout ? `<h2>Payout (manual record)</h2><p>${e(`${d.payout.method} reference ${d.payout.externalReferenceMasked}, paid on ${d.payout.paidOn}.`)} ${money(d.payout.amountPesewas)}${d.payout.partialReason ? ` ${e(`Partial: ${d.payout.partialReason}`)}` : ""}</p>` : ""}
<p class="p">${e(`Calculator ${s.calculatorVersion ?? ""}. Input hash ${s.inputHash ?? ""}.`)}</p>
</body></html>
`;
}
