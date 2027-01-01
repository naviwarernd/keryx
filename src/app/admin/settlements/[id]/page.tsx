import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDateTime } from "@/components/admin/format";
import { formatGhs } from "@/components/admin/quote-text";
import { AUDIT_WORDS, BLOCKER_WORDS, EXCLUSION_WORDS, MANUAL_NOTICE, SETTLEMENT_ERRORS, SETTLEMENT_FIELD_WORDS, SETTLEMENT_NOTICES, STATUS_WORDS } from "@/components/admin/settlement-text";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { getSettlement } from "@/modules/settlements/service";
import { approveSettlementAction, createRevisionAction, recomputeSettlementAction, recordPayoutAction } from "../actions";

export const metadata: Metadata = { title: "Statement", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const th = "border-b-2 border-midnight/30 py-2 pr-3";
const td = "border-b border-midnight/15 py-2 pr-3 align-top";
const today = () => new Date().toISOString().slice(0, 10);

export default async function SettlementDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const { id } = await params;
  const query = await searchParams;
  let detail: Awaited<ReturnType<typeof getSettlement>>;
  try {
    detail = await getSettlement(getDb(), staff, id);
  } catch (error) {
    if (error instanceof AdminError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) notFound();
    throw error;
  }
  const { settlement: s, snapshot, agreement, payout, live, revisions, timeline } = detail;
  const calc = snapshot?.calculation ?? null;
  const notice = SETTLEMENT_NOTICES[first(query.snotice) ?? ""];
  const code = first(query.serror);
  const fields = (first(query.sfields) ?? "").split(",").filter((f) => SETTLEMENT_FIELD_WORDS[f]).map((f) => SETTLEMENT_FIELD_WORDS[f]);
  const period = s.periodStart.slice(0, 7);
  const latest = revisions.reduce((m, r) => Math.max(m, r.revision), 0);
  const draft = s.status === "DRAFT";
  const approved = s.status === "APPROVED";
  const canRevise = (approved || s.status === "PAID") && s.revision === latest;
  const keys = { approve: randomUUID(), payout: randomUUID() };
  const blockers = live?.blockers ?? [];
  const canApprove = draft && live !== null && live.status === "OK" && !live.stale;

  return (
    <div className="space-y-6">
      <p><Link href="/admin/settlements" className={linkClass}>Back to settlements</Link></p>
      <div>
        <h1 className="break-words text-3xl font-bold sm:text-4xl" data-testid="settlement-heading">Statement {period}, revision {s.revision}</h1>
        <p className="mt-1 break-words" data-testid="settlement-status">
          {s.siteName ?? "Site"} · <strong>{STATUS_WORDS[s.status] ?? s.status}</strong> · created {formatDateTime(new Date(s.createdAt))}
        </p>
      </div>
      <p className="max-w-2xl rounded-lg border-2 border-midnight bg-white p-3 text-sm" data-testid="manual-notice">{MANUAL_NOTICE}</p>
      {notice ? <p role="status" data-testid="settlement-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? (
        <p role="alert" data-testid="settlement-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {SETTLEMENT_ERRORS[code] ?? "Something went wrong. Try again."}
          {fields.length ? ` Check: ${fields.join("; ")}.` : ""}
        </p>
      ) : null}

      <section aria-labelledby="totals-heading" className={panelClass}>
        <h2 id="totals-heading" className="mb-3 text-xl font-bold">Inputs and totals</h2>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div><dt className="text-sm font-semibold">Attributable media receipts (share base)</dt><dd data-testid="share-base">{formatGhs(s.attributableReceiptsPesewas)}</dd></div>
          <div><dt className="text-sm font-semibold">Host share</dt><dd data-testid="share-bps">{s.shareBps} basis points ({(s.shareBps / 100).toFixed(2)}%)</dd></div>
          <div><dt className="text-sm font-semibold">Amount due to host</dt><dd data-testid="amount-due">{formatGhs(s.amountDuePesewas)}</dd></div>
          {BigInt(detail.previouslyPaidPesewas) > 0n ? (
            <>
              <div><dt className="text-sm font-semibold">Already paid on earlier revisions</dt><dd data-testid="previously-paid">{formatGhs(detail.previouslyPaidPesewas)}</dd></div>
              <div><dt className="text-sm font-semibold">Net remaining to pay</dt><dd data-testid="net-remaining">{formatGhs(detail.netRemainingPesewas)}</dd></div>
            </>
          ) : null}
          <div><dt className="text-sm font-semibold">Allocation method</dt><dd className="break-words">{s.allocationMethod}</dd></div>
          {calc ? (
            <>
              <div><dt className="text-sm font-semibold">Gross attributable media receipts</dt><dd>{formatGhs(calc.grossAttributablePesewas)}</dd></div>
              <div><dt className="text-sm font-semibold">Refunds and credits deducted</dt><dd>{formatGhs(calc.deductionsPesewas)}</dd></div>
              <div className="sm:col-span-2"><dt className="text-sm font-semibold">Rounding</dt><dd>{calc.roundingRule}</dd></div>
            </>
          ) : null}
          {agreement ? (
            <div className="sm:col-span-2">
              <dt className="text-sm font-semibold">Host agreement used</dt>
              <dd className="break-words" data-testid="agreement-used">Version {agreement.version}, reference {agreement.agreementReference}, signed on {agreement.signedOn}, effective {agreement.effectiveFrom} to {agreement.effectiveTo ?? "open ended"} (exclusive)</dd>
            </div>
          ) : null}
          <div className="sm:col-span-2"><dt className="text-sm font-semibold">Input hash</dt><dd className="break-all font-mono text-sm" data-testid="input-hash">{s.inputHash ?? "None"}</dd></div>
          <div className="sm:col-span-2"><dt className="text-sm font-semibold">Calculator version</dt><dd>{s.calculatorVersion ?? "None"}</dd></div>
        </dl>
        {s.supersedesId ? <p className="mt-3 text-sm">This revision corrects an earlier statement. {snapshot?.revisionReason ? `Reason: ${snapshot.revisionReason}` : ""}</p> : null}
      </section>

      {calc ? (
        <section aria-labelledby="breakdown-heading" className={panelClass}>
          <h2 id="breakdown-heading" className="mb-3 text-xl font-bold">Line breakdown</h2>
          {calc.breakdown.length === 0 ? <p data-testid="breakdown-empty">No verified screen receipts fall in this month.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[48rem] border-collapse text-left text-sm" data-testid="breakdown-table">
                <caption className="sr-only">Receipts and deductions by booking line</caption>
                <thead><tr>{["Kind", "Booking", "Payment ref (last 4)", "Attributed on", "Cash on line", "Attributable media", "Tax and production left out"].map((h) => <th key={h} scope="col" className={th}>{h}</th>)}</tr></thead>
                <tbody>
                  {calc.breakdown.map((r, i) => (
                    <tr key={`${r.paymentId}-${r.lineId}-${r.adjustmentId ?? "p"}-${i}`} data-testid="breakdown-row">
                      <td className={td}>{r.kind === "RECEIPT" ? "Receipt" : r.adjustmentKind === "CREDIT" ? "Credit" : "Refund"}</td>
                      <td className={`${td} break-all`}>{r.bookingReference}</td>
                      <td className={`${td} break-all`}>{r.paymentReference}</td>
                      <td className={td}>{r.attributedOn}</td>
                      <td className={td}>{formatGhs(r.lineShareOfCashPesewas)}</td>
                      <td className={td}>{formatGhs(r.attributablePesewas)}</td>
                      <td className={td}>{formatGhs(r.excludedTaxProductionPesewas)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {calc ? (
        <section aria-labelledby="recon-heading" className={panelClass} data-testid="reconciliation">
          <h2 id="recon-heading" className="mb-3 text-xl font-bold">Reconciliation</h2>
          <h3 className="font-bold">Included payments</h3>
          <p data-testid="included-count">{calc.includedPaymentIds.length} verified payment{calc.includedPaymentIds.length === 1 ? "" : "s"} included. References are shown by last 4 characters only.</p>
          <h3 className="mt-4 font-bold">Exclusions</h3>
          {calc.exclusions.length === 0 ? <p>No exclusions.</p> : (
            <ul className="list-disc space-y-1 pl-5" data-testid="exclusions">
              {calc.exclusions.map((x, i) => (
                <li key={i} className="break-words">{EXCLUSION_WORDS[x.reason] ?? x.reason}{x.paymentReference ? `, payment ${x.paymentReference}` : ""}{x.amountPesewas !== null ? `, ${formatGhs(x.amountPesewas)}` : ""}</li>
              ))}
            </ul>
          )}
          {calc.warnings.length > 0 ? (
            <>
              <h3 className="mt-4 font-bold">Open items</h3>
              <ul className="list-disc space-y-1 pl-5" data-testid="warnings">{calc.warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>
            </>
          ) : null}
          <h3 className="mt-4 font-bold">Delivery reports (read only, never used in the arithmetic)</h3>
          {snapshot && snapshot.reports.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5" data-testid="report-recon">
              {snapshot.reports.map((r) => (
                <li key={r.bookingId} className="break-words">
                  <Link href={`/admin/bookings/${r.bookingId}`} className={linkClass}>{r.bookingReference}</Link>: {r.source === "MODULE" ? "published report" : r.source === "EXCEPTION" ? "admin exception" : "no published report or exception"}. {r.message}
                </li>
              ))}
            </ul>
          ) : <p>No bookings to reconcile.</p>}
        </section>
      ) : null}

      {draft && live ? (
        <section aria-labelledby="live-heading" className={panelClass} data-testid="live-check">
          <h2 id="live-heading" className="mb-3 text-xl font-bold">Check against current records</h2>
          {live.stale ? <p role="status" data-testid="stale-note" className="font-semibold">Records changed since this draft was computed. Recompute before approving.</p> : <p data-testid="fresh-note">This draft matches the current records.</p>}
          {blockers.length > 0 ? (
            <ul className="mt-2 list-disc space-y-1 pl-5" data-testid="live-blockers">
              {blockers.map((b, i) => <li key={`${b.code}-${i}`}><span className="font-semibold">{BLOCKER_WORDS[b.code] ?? b.code}</span>: {b.message}</li>)}
            </ul>
          ) : null}
        </section>
      ) : null}

      {draft ? (
        <section aria-labelledby="draft-actions-heading" className={panelClass}>
          <h2 id="draft-actions-heading" className="mb-3 text-xl font-bold">Recompute and approve</h2>
          <p className="mb-3 max-w-2xl">Approval is for a finished month. It freezes the agreement, the payments and the calculation. Later changes never alter an approved statement.</p>
          <div className="flex flex-wrap gap-4">
            <form action={recomputeSettlementAction} aria-label="Recompute statement">
              <input type="hidden" name="settlementId" value={s.id} />
              <input type="hidden" name="expectedVersion" value={s.version} />
              <button type="submit" className={secondaryButtonClass}>Recompute</button>
            </form>
            {canApprove ? (
              <form action={approveSettlementAction} aria-label="Approve statement">
                <input type="hidden" name="settlementId" value={s.id} />
                <input type="hidden" name="expectedVersion" value={s.version} />
                <input type="hidden" name="expectedInputHash" value={s.inputHash ?? ""} />
                <input type="hidden" name="idempotencyKey" value={keys.approve} />
                {live && live.reportedPayments > 0 ? (
                  <div className="mb-3 flex max-w-md items-start gap-2" data-testid="reported-ack">
                    <input id="ack-reported" name="acknowledgeReportedPayments" type="checkbox" className="mt-1 h-5 w-5" />
                    <label htmlFor="ack-reported">{live.reportedPayments} reported payment(s) are awaiting verification and are not counted. I approve this statement without them.</label>
                  </div>
                ) : null}
                <button type="submit" className={primaryButtonClass}>Approve statement</button>
              </form>
            ) : <p data-testid="approve-unavailable" className="self-center">Approval is not available until the draft matches current records and nothing blocks it.</p>}
          </div>
        </section>
      ) : null}

      {approved ? (
        <section aria-labelledby="payout-heading" className={panelClass}>
          <h2 id="payout-heading" className="mb-3 text-xl font-bold">Record a manual payout</h2>
          <p className="mb-3 max-w-2xl">Record a transfer you made yourself, outside this system. Nothing is sent from here. Amount due: {formatGhs(s.amountDuePesewas)}.{BigInt(detail.previouslyPaidPesewas) > 0n ? ` Already paid on earlier revisions: ${formatGhs(detail.previouslyPaidPesewas)}. Net remaining: ${formatGhs(detail.netRemainingPesewas)}.` : ""}</p>
          {BigInt(detail.netRemainingPesewas) <= 0n ? <p data-testid="nothing-due">Nothing remains to pay on this statement{BigInt(detail.netRemainingPesewas) < 0n ? `; earlier revisions overpaid by ${formatGhs(String(-BigInt(detail.netRemainingPesewas)))}, which you settle with the host by hand` : ""}. Approved is the final state, and no payout is recorded.</p> : (
            <form action={recordPayoutAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Record manual payout">
              <input type="hidden" name="settlementId" value={s.id} />
              <input type="hidden" name="expectedVersion" value={s.version} />
              <input type="hidden" name="idempotencyKey" value={keys.payout} />
              <div className="min-w-0">
                <label htmlFor="p-method" className={labelClass}>Method</label>
                <select id="p-method" name="method" defaultValue="BANK" className={inputClass}>
                  <option value="BANK">Bank transfer</option>
                  <option value="MOMO">Mobile money</option>
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor="p-ref" className={labelClass}>Bank or mobile money reference</label>
                <input id="p-ref" name="externalReference" maxLength={200} autoComplete="off" className={inputClass} />
              </div>
              <div className="min-w-0">
                <label htmlFor="p-date" className={labelClass}>Paid on</label>
                <input id="p-date" name="paidOn" type="date" max={today()} className={inputClass} />
              </div>
              <div className="min-w-0">
                <label htmlFor="p-amount" className={labelClass}>Amount in pesewas</label>
                <input id="p-amount" name="amountPesewas" inputMode="numeric" defaultValue={detail.netRemainingPesewas} className={inputClass} />
              </div>
              <div className="min-w-0 sm:col-span-2">
                <label htmlFor="p-partial" className={labelClass}>Reason, only if the amount is less than the amount still due</label>
                <input id="p-partial" name="partialReason" maxLength={500} className={inputClass} />
              </div>
              <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>Record manual payout</button></div>
            </form>
          )}
        </section>
      ) : null}

      {payout ? (
        <section aria-labelledby="payout-record-heading" className={panelClass} data-testid="payout-record">
          <h2 id="payout-record-heading" className="mb-3 text-xl font-bold">Manual payout record</h2>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div><dt className="text-sm font-semibold">Method</dt><dd>{payout.method === "BANK" ? "Bank transfer" : "Mobile money"}</dd></div>
            <div><dt className="text-sm font-semibold">Reference (last 4)</dt><dd className="break-all">{payout.externalReferenceMasked}</dd></div>
            <div><dt className="text-sm font-semibold">Paid on</dt><dd>{payout.paidOn}</dd></div>
            <div><dt className="text-sm font-semibold">Amount</dt><dd>{formatGhs(payout.amountPesewas)}</dd></div>
            {payout.partialReason ? <div className="sm:col-span-2"><dt className="text-sm font-semibold">Partial payout reason</dt><dd className="break-words">{payout.partialReason}</dd></div> : null}
          </dl>
          <p className="mt-3 text-sm">This records a transfer made outside the system. No money moved through Keryx.</p>
        </section>
      ) : null}

      <section aria-labelledby="download-heading" className={panelClass}>
        <h2 id="download-heading" className="mb-3 text-xl font-bold">Download</h2>
        <p className="mb-3 max-w-2xl">Printable HTML and CSV for you to send to the host yourself. Each download is recorded in the audit trail.</p>
        <ul className="flex flex-wrap gap-4">
          <li><a href={`/api/v1/admin/settlements/${s.id}/download?format=html`} className={secondaryButtonClass} data-testid="download-html">Download HTML</a></li>
          <li><a href={`/api/v1/admin/settlements/${s.id}/download?format=csv`} className={secondaryButtonClass} data-testid="download-csv">Download CSV</a></li>
        </ul>
      </section>

      {canRevise ? (
        <section aria-labelledby="revision-heading" className={panelClass}>
          <h2 id="revision-heading" className="mb-3 text-xl font-bold">Correct this statement</h2>
          <p className="mb-3 max-w-2xl">An approved or paid statement is never edited. A correction creates a new draft revision that refers to this one.</p>
          <form action={createRevisionAction} className="max-w-xl space-y-3" aria-label="Create correction revision">
            <input type="hidden" name="settlementId" value={s.id} />
            <div>
              <label htmlFor="r-reason" className={labelClass}>Why a correction is needed</label>
              <input id="r-reason" name="reason" maxLength={500} className={inputClass} />
            </div>
            <button type="submit" className={secondaryButtonClass}>Create correction revision</button>
          </form>
        </section>
      ) : null}

      <section aria-labelledby="rev-heading" className={panelClass}>
        <h2 id="rev-heading" className="mb-3 text-xl font-bold">Revisions</h2>
        <ul className="list-disc space-y-1 pl-5" data-testid="revision-list">
          {revisions.map((r) => (
            <li key={r.id}>{r.id === s.id ? <strong>Revision {r.revision} (this page)</strong> : <Link href={`/admin/settlements/${r.id}`} className={linkClass}>Revision {r.revision}</Link>}, {STATUS_WORDS[r.status] ?? r.status}, {formatGhs(r.amountDuePesewas)}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="timeline-heading" className={panelClass}>
        <h2 id="timeline-heading" className="mb-3 text-xl font-bold">Audit timeline</h2>
        {timeline.length === 0 ? <p>No events yet.</p> : (
          <ul className="space-y-1" data-testid="timeline">
            {timeline.map((t) => <li key={t.id}>{formatDateTime(new Date(t.occurredAt))}: {AUDIT_WORDS[t.action] ?? t.action}</li>)}
          </ul>
        )}
      </section>
    </div>
  );
}
