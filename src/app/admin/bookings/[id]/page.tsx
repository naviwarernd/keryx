import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { BOOKING_ERRORS, BOOKING_NOTICES, BOOKING_STATUS_WORDS, FINANCIAL_WORDS, PAYMENT_STATE_WORDS, PAYMENT_STATUS_WORDS, TARGET_WORDS } from "@/components/admin/booking-text";
import { CREATIVE_STATUS_WORDS, SCAN_WORDS } from "@/components/admin/creative-text";
import { formatDateTime } from "@/components/admin/format";
import { fieldList, formatGhs } from "@/components/admin/quote-text";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { getCreativeStorageMode } from "@/lib/env";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { renewalRequestsOfBooking } from "@/modules/renewals/service";
import { startRenewalQuoteAction } from "@/app/admin/settlements/actions";
import { SETTLEMENT_ERRORS } from "@/components/admin/settlement-text";
import { getBookingOperations } from "@/modules/bookings/operations";
import { getBookingDetail, getBookingTimeline } from "@/modules/bookings/service";
import { listCreatives } from "@/modules/creatives/service";
import { getBookingDelivery } from "@/modules/delivery/report";
import { reportRows } from "@/modules/delivery/render";
import { DELIVERY_ERRORS, DELIVERY_NOTICES, EVIDENCE_KIND_WORDS } from "@/components/admin/delivery-text";
import { EvidenceUpload } from "@/components/admin/EvidenceUpload";
import { createReportDraftAction, publishReportAction, reviewEvidenceAction } from "@/app/admin/delivery/actions";
import {
  activateBookingAction,
  cancelBookingAction,
  completeBookingAction,
  creativeRecordAction,
  openIncidentAction,
  recordAdjustmentAction,
  recordPaymentAction,
  recordScheduleAction,
  reissueInvoiceAction,
  rejectPaymentAction,
  reportExceptionAction,
  resolveIncidentAction,
  reversePaymentAction,
  scheduleBookingAction,
  verifyPaymentAction,
  voidInvoiceAction,
} from "../actions";

export const metadata: Metadata = { title: "Booking", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const nowLocalInput = () => new Date().toISOString().slice(0, 16);

export default async function BookingDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  let detail: Awaited<ReturnType<typeof getBookingDetail>>;
  let ops: Awaited<ReturnType<typeof getBookingOperations>>;
  let timeline: Awaited<ReturnType<typeof getBookingTimeline>>;
  let creatives: Awaited<ReturnType<typeof listCreatives>>;
  let delivery: Awaited<ReturnType<typeof getBookingDelivery>>;
  let renewals: Awaited<ReturnType<typeof renewalRequestsOfBooking>>;
  try {
    detail = await getBookingDetail(db, staff, id);
    ops = await getBookingOperations(db, staff, id);
    timeline = await getBookingTimeline(db, staff, id);
    creatives = await listCreatives(db, staff, { bookingId: id });
    delivery = await getBookingDelivery(db, staff, id);
    renewals = await renewalRequestsOfBooking(db, staff, id);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { booking, invoices, payment } = detail;
  const dNotice = DELIVERY_NOTICES[first(query.dnotice) ?? ""];
  const dCode = first(query.derror);
  const wallLines = delivery.lines.filter((l) => l.format === "WALL");
  const screenLines = delivery.lines.filter((l) => l.format === "SCREEN");
  const lineLabel = (l: (typeof delivery.lines)[number]) => `${l.format === "WALL" ? "Wall" : "Screen"} line, placement ${l.placementId.slice(0, 8)}, ${l.startDate} to ${l.endDate}`;
  const evidenceOpen = ["SCHEDULED", "LIVE", "COMPLETED"].includes(booking.status);
  const reportsOpen = booking.status === "LIVE" || booking.status === "COMPLETED";
  const issued = invoices.find((i) => i.invoice.state === "ISSUED") ?? null;
  const notice = BOOKING_NOTICES[first(query.notice) ?? ""];
  const code = first(query.error);
  const fields = fieldList(query.fields);
  const status = booking.status;
  const storageOn = getCreativeStorageMode() !== "off";
  const open = status === "CONFIRMED" || status === "SCHEDULED" || status === "LIVE";
  const keys = { schedule: randomUUID(), creative: randomUUID(), report: randomUUID(), step: randomUUID(), cancel: randomUUID() };
  const target = (t: string) => ops.transitions.find((x) => x.target === t);
  const cancelOffered = Boolean(target("CANCELLED"));
  const placements = [...new Map(booking.lines.map((l) => [l.placementId, l])).values()];
  const hidden = (
    <>
      <input type="hidden" name="bookingId" value={booking.id} />
      <input type="hidden" name="expectedVersion" value={booking.version} />
    </>
  );
  const bookingOnly = <input type="hidden" name="bookingId" value={booking.id} />;
  const blockerList = (t: string) => {
    const blockers = target(t)?.blockers ?? [];
    return blockers.length ? (
      <ul className="mt-2 list-disc pl-5" data-testid={`blockers-${t}`}>
        {blockers.map((b) => <li key={b.code}><span className="font-semibold">{b.code.toLowerCase().replaceAll("_", " ")}</span>: {b.message}</li>)}
      </ul>
    ) : null;
  };

  return (
    <div className="space-y-6">
      <p><Link href="/admin/bookings" className={linkClass}>Back to bookings</Link></p>
      <div>
        <h1 className="break-all text-3xl font-bold sm:text-4xl" data-testid="booking-heading">{booking.reference}</h1>
        <p className="mt-1" data-testid="booking-status">
          {BOOKING_STATUS_WORDS[status] ?? status} · <Link href={`/admin/organizations/${booking.organizationId}`} className={`${linkClass} break-words`}>{booking.organizationName}</Link> · quote{" "}
          <Link href={`/admin/quotes/${booking.quoteId}`} className={`${linkClass} break-all`}>{booking.quoteReference}</Link>
        </p>
        <p className="mt-1">Dates {booking.startDate} to {booking.endDate} (end exclusive, Accra time) · confirmed {formatDateTime(booking.confirmedAt)}</p>
      </div>
      {ops.blocked ? (
        <p role="status" data-testid="blocked-banner" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          Blocked: an open incident affects a placement of this live booking. Resolve it below. This is derived from the incident and is not a stored state.
        </p>
      ) : null}
      {notice ? <p role="status" data-testid="booking-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? (
        <p role="alert" data-testid="booking-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {BOOKING_ERRORS[code] ?? "Something went wrong. Try again."}
          {fields.length ? ` Check: ${fields.join("; ")}.` : ""}
        </p>
      ) : null}

      {open ? (
        <section aria-labelledby="next-heading" className={panelClass} data-testid="next-step">
          <h2 id="next-heading" className="mb-2 text-xl font-bold">Next step</h2>
          {status === "CONFIRMED" ? (
            <>
              <p>Scheduling needs the invoice fully paid by verified payments, creative approval, an eligible placement with no open incident, and a recorded schedule.</p>
              {blockerList("SCHEDULED")}
              {target("SCHEDULED")?.blockers.length === 0 ? (
                <form action={scheduleBookingAction} className="mt-3" aria-label="Schedule booking">
                  {hidden}
                  <input type="hidden" name="idempotencyKey" value={keys.step} />
                  <button type="submit" className={primaryButtonClass}>{TARGET_WORDS.SCHEDULED}</button>
                </form>
              ) : null}
            </>
          ) : null}
          {status === "SCHEDULED" ? (
            <>
              <p>Going live is never automatic. Record the actual activation time and the evidence you saw, within the contracted dates.</p>
              {blockerList("LIVE")}
              {target("LIVE")?.blockers.length === 0 ? (
                <form action={activateBookingAction} className="mt-3 grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Confirm activation">
                  {hidden}
                  <input type="hidden" name="idempotencyKey" value={keys.step} />
                  <div className="min-w-0">
                    <label htmlFor="a-at" className={labelClass}>Activated at (Accra time)</label>
                    <input id="a-at" name="activatedAt" type="datetime-local" defaultValue={nowLocalInput()} className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="a-note" className={labelClass}>Evidence note</label>
                    <input id="a-note" name="evidenceNote" maxLength={1000} className={inputClass} />
                  </div>
                  <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>{TARGET_WORDS.LIVE}</button></div>
                </form>
              ) : null}
            </>
          ) : null}
          {status === "LIVE" ? (
            <>
              <p>Completion needs the end date to have passed and the report or evidence gate to be met.</p>
              {blockerList("COMPLETED")}
              {target("COMPLETED")?.blockers.length === 0 ? (
                <form action={completeBookingAction} className="mt-3" aria-label="Complete booking">
                  {hidden}
                  <input type="hidden" name="idempotencyKey" value={keys.step} />
                  <button type="submit" className={primaryButtonClass}>{TARGET_WORDS.COMPLETED}</button>
                </form>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="gates-heading" className={panelClass}>
        <h2 id="gates-heading" className="mb-2 text-xl font-bold">Gates and schedule</h2>
        <ul className="list-disc space-y-1 pl-5">
          <li data-testid="gate-creative"><strong>Creative:</strong> {ops.creative.message}</li>
          <li data-testid="gate-report"><strong>Report and evidence:</strong> {ops.reportEvidence.message}</li>
          {ops.activation ? <li data-testid="activation-record"><strong>Activation:</strong> confirmed {formatDateTime(ops.activation.activatedAt)}. Evidence note: {ops.activation.evidenceNote}</li> : null}
        </ul>
        {storageOn ? (
          <div className="mt-4" data-testid="creative-status-panel">
            <h3 className="font-bold">Creative versions</h3>
            {creatives.length === 0 ? (
              <p className="text-sm" data-testid="creative-none">No creative has been uploaded for this booking yet.</p>
            ) : (
              <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="creative-versions">
                {creatives.map((c) => (
                  <li key={c.id}>Version {c.versionNo}: {CREATIVE_STATUS_WORDS[c.status] ?? c.status} · {SCAN_WORDS[c.scanStatus] ?? c.scanStatus}</li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-sm"><Link href="/admin/creatives" className={linkClass}>Open the creative review queue</Link></p>
          </div>
        ) : null}
        {open && !ops.creative.approved && !storageOn ? (
          <form action={creativeRecordAction} className="mt-4 max-w-xl space-y-3" aria-label="Record creative approval manually">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={keys.creative} />
            <p className="text-sm">Creative storage is switched off, so the creative review queue is unavailable. This manual record is deprecated and stops working once storage is enabled. Record that you reviewed and approved the creative yourself. The record is permanent and audited.</p>
            <div>
              <label htmlFor="g-creative" className={labelClass}>Reason (required)</label>
              <input id="g-creative" name="reason" maxLength={500} className={inputClass} />
            </div>
            <button type="submit" className={secondaryButtonClass}>Record creative approved (manual)</button>
          </form>
        ) : null}
        {open && !ops.reportEvidence.approved ? (
          <form action={reportExceptionAction} className="mt-4 max-w-xl space-y-3" aria-label="Record report exception">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={keys.report} />
            <p className="text-sm">Reports and evidence do not exist yet. An exception lets completion proceed. It needs a reason and is audited.</p>
            <div>
              <label htmlFor="g-report" className={labelClass}>Reason (required)</label>
              <input id="g-report" name="reason" maxLength={500} className={inputClass} />
            </div>
            <button type="submit" className={secondaryButtonClass}>Record report exception</button>
          </form>
        ) : null}

        <h3 className="mb-2 mt-6 text-lg font-bold">Schedule readiness</h3>
        {ops.schedule ? (
          <p data-testid="schedule-summary" className="mb-3 break-words">
            Window: {ops.schedule.operatingWindow}. {ops.schedule.loopDescription ? `Loop: ${ops.schedule.loopDescription}. ` : ""}Device or playlist: {ops.schedule.deviceReference}.
          </p>
        ) : (
          <p data-testid="schedule-empty" className="mb-3">No schedule readiness is recorded yet.</p>
        )}
        {status === "CONFIRMED" || status === "SCHEDULED" ? (
          <form action={recordScheduleAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Schedule readiness">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={keys.schedule} />
            <div className="min-w-0">
              <label htmlFor="s-window" className={labelClass}>Agreed operating window</label>
              <input id="s-window" name="operatingWindow" maxLength={300} defaultValue={ops.schedule?.operatingWindow ?? ""} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="s-device" className={labelClass}>Device or playlist reference</label>
              <input id="s-device" name="deviceReference" maxLength={300} defaultValue={ops.schedule?.deviceReference ?? ""} className={inputClass} />
            </div>
            <div className="min-w-0 sm:col-span-2">
              <label htmlFor="s-loop" className={labelClass}>Loop description (optional)</label>
              <input id="s-loop" name="loopDescription" maxLength={500} defaultValue={ops.schedule?.loopDescription ?? ""} className={inputClass} />
            </div>
            <div className="sm:col-span-2"><button type="submit" className={secondaryButtonClass}>Save schedule readiness</button></div>
          </form>
        ) : null}
      </section>

      <section aria-labelledby="invoice-heading" className={panelClass} data-testid="invoice-panel">
        <h2 id="invoice-heading" className="mb-2 text-xl font-bold">Invoice and payments</h2>
        {payment ? (
          <p data-testid="payment-status" className="mb-3">
            Status <strong>{PAYMENT_STATUS_WORDS[payment.status] ?? payment.status}</strong>{payment.overpaid ? ` (overpaid by ${formatGhs(payment.overpaidByPesewas)})` : ""} · total {formatGhs(payment.totalPesewas)} · verified {formatGhs(payment.verifiedPesewas)} · refunds and credits {formatGhs(payment.adjustedPesewas)} · outstanding {formatGhs(payment.outstandingPesewas)} · {payment.awaitingVerification} awaiting verification
          </p>
        ) : (
          <p data-testid="no-invoice" className="mb-3">There is no issued invoice for this booking.</p>
        )}
        <p className="mb-4 max-w-2xl text-sm">Status is worked out from verified payments only. A reported payment or a screenshot never counts. No payment provider is connected and Keryx moves no money.</p>

        {invoices.map((bill, n) => (
          <div key={bill.invoice.id} className="mb-6 space-y-3 border-t border-midnight/15 pt-4" data-testid={`invoice-${bill.invoice.state}`}>
            <h3 className="text-lg font-bold">
              <span className="break-all">{bill.invoice.reference}</span> · {bill.invoice.state === "VOID" ? "Void" : "Issued"} · {formatGhs(bill.invoice.totalPesewas)}
            </h3>
            <p className="break-words text-sm">
              Subtotal {formatGhs(bill.invoice.subtotalPesewas)} + tax {formatGhs(bill.invoice.taxPesewas)} (copied from the accepted quote, entered by you) · issued {formatDateTime(bill.invoice.issuedAt)}
              {bill.invoice.voidReason ? ` · voided ${formatDateTime(bill.invoice.voidedAt)}: ${bill.invoice.voidReason}` : ""}
            </p>
            {bill.payments.length === 0 ? <p>No payments recorded.</p> : (
              <ul className="divide-y divide-midnight/15" data-testid="payment-list">
                {bill.payments.map((p, i) => (
                  <li key={p.id} className="space-y-2 py-3" data-testid={`payment-${p.state}`}>
                    <p className="break-words font-semibold">
                      {formatGhs(p.amountPesewas)} {p.currency} · {p.method} {p.provider} · {PAYMENT_STATE_WORDS[p.state] ?? p.state}
                    </p>
                    <p className="break-all text-sm">Reference {p.reference} · reported {formatDateTime(p.reportedAt)}{p.clearanceRef ? ` · cleared-funds evidence ${p.clearanceRef}` : ""}{p.decisionReason ? ` · reason: ${p.decisionReason}` : ""}</p>
                    {p.state === "REPORTED" && open ? (
                      <div className="grid gap-4 lg:grid-cols-2">
                        <form action={verifyPaymentAction} className="space-y-3 rounded border border-midnight/20 p-3" aria-label={`Verify payment ${n}-${i + 1}`}>
                          {bookingOnly}
                          <input type="hidden" name="paymentId" value={p.id} />
                          <input type="hidden" name="expectedVersion" value={p.version} />
                          <div>
                            <label htmlFor={`v-${n}-${i}-ref`} className={labelClass}>Cleared-funds evidence reference</label>
                            <input id={`v-${n}-${i}-ref`} name="clearanceRef" maxLength={200} className={inputClass} />
                          </div>
                          <div className="flex items-start gap-2">
                            <input id={`v-${n}-${i}-ok`} name="confirmClearedFunds" type="checkbox" className="mt-1 h-5 w-5" />
                            <label htmlFor={`v-${n}-${i}-ok`} className="font-semibold">I saw these funds as cleared in the bank or mobile money record. A screenshot is not enough.</label>
                          </div>
                          <button type="submit" className={primaryButtonClass}>Verify payment</button>
                        </form>
                        <form action={rejectPaymentAction} className="space-y-3 rounded border border-midnight/20 p-3" aria-label={`Reject payment ${n}-${i + 1}`}>
                          {bookingOnly}
                          <input type="hidden" name="paymentId" value={p.id} />
                          <input type="hidden" name="expectedVersion" value={p.version} />
                          <div>
                            <label htmlFor={`r-${n}-${i}-reason`} className={labelClass}>Reason for rejecting</label>
                            <input id={`r-${n}-${i}-reason`} name="reason" maxLength={500} className={inputClass} />
                          </div>
                          <button type="submit" className={secondaryButtonClass}>Reject payment</button>
                        </form>
                      </div>
                    ) : null}
                    {p.state === "VERIFIED" ? (
                      <div className="grid gap-4 lg:grid-cols-2">
                        <form action={reversePaymentAction} className="space-y-3 rounded border border-midnight/20 p-3" aria-label={`Reverse payment ${n}-${i + 1}`}>
                          {bookingOnly}
                          <input type="hidden" name="paymentId" value={p.id} />
                          <input type="hidden" name="expectedVersion" value={p.version} />
                          <div>
                            <label htmlFor={`x-${n}-${i}-reason`} className={labelClass}>Reason for reversing</label>
                            <input id={`x-${n}-${i}-reason`} name="reason" maxLength={500} className={inputClass} />
                          </div>
                          <button type="submit" className={secondaryButtonClass}>Reverse payment</button>
                        </form>
                        <form action={recordAdjustmentAction} className="space-y-3 rounded border border-midnight/20 p-3" aria-label={`Record refund or credit ${n}-${i + 1}`}>
                          {bookingOnly}
                          <input type="hidden" name="invoiceId" value={bill.invoice.id} />
                          <input type="hidden" name="paymentId" value={p.id} />
                          <input type="hidden" name="expectedPaymentVersion" value={p.version} />
                          <div>
                            <label htmlFor={`j-${n}-${i}-kind`} className={labelClass}>Kind</label>
                            <select id={`j-${n}-${i}-kind`} name="kind" className={inputClass} defaultValue="REFUND">
                              <option value="REFUND">Refund</option>
                              <option value="CREDIT">Credit</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor={`j-${n}-${i}-amt`} className={labelClass}>Amount in pesewas</label>
                            <input id={`j-${n}-${i}-amt`} name="amountPesewas" inputMode="numeric" className={inputClass} />
                          </div>
                          <div>
                            <label htmlFor={`j-${n}-${i}-reason`} className={labelClass}>Reason</label>
                            <input id={`j-${n}-${i}-reason`} name="reason" maxLength={500} className={inputClass} />
                          </div>
                          <div>
                            <label htmlFor={`j-${n}-${i}-ref`} className={labelClass}>External reference (optional)</label>
                            <input id={`j-${n}-${i}-ref`} name="externalRef" maxLength={160} className={inputClass} />
                          </div>
                          <button type="submit" className={secondaryButtonClass}>Record refund or credit</button>
                        </form>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {bill.adjustments.length ? (
              <ul className="list-disc pl-5 text-sm" data-testid="adjustment-list">
                {bill.adjustments.map((a) => <li key={a.id}>{a.kind.toLowerCase()} {formatGhs(a.amountPesewas)} {a.currency} · {formatDateTime(a.createdAt)} · {a.reason}</li>)}
              </ul>
            ) : null}
            {bill.invoice.state === "ISSUED" && open ? (
              <>
                <form action={recordPaymentAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Record payment">
                  {bookingOnly}
                  <input type="hidden" name="invoiceId" value={bill.invoice.id} />
                  <h4 className="text-lg font-bold sm:col-span-2">Record a reported payment</h4>
                  <div className="min-w-0">
                    <label htmlFor="p-method" className={labelClass}>Method</label>
                    <select id="p-method" name="method" className={inputClass} defaultValue="MOMO">
                      <option value="MOMO">Mobile money</option>
                      <option value="BANK">Bank transfer</option>
                    </select>
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="p-provider" className={labelClass}>Bank or mobile money network</label>
                    <input id="p-provider" name="provider" maxLength={80} className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="p-ref" className={labelClass}>Payment reference</label>
                    <input id="p-ref" name="reference" maxLength={120} autoComplete="off" className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="p-amount" className={labelClass}>Amount in pesewas</label>
                    <input id="p-amount" name="amountPesewas" inputMode="numeric" className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="p-currency" className={labelClass}>Currency</label>
                    <input id="p-currency" name="currency" maxLength={8} defaultValue={bill.invoice.currency} className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="p-at" className={labelClass}>Reported at (Accra time)</label>
                    <input id="p-at" name="reportedAt" type="datetime-local" defaultValue={nowLocalInput()} className={inputClass} />
                  </div>
                  <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>Record payment</button></div>
                </form>
                <form action={voidInvoiceAction} className="max-w-xl space-y-3" aria-label="Void invoice">
                  {bookingOnly}
                  <input type="hidden" name="invoiceId" value={bill.invoice.id} />
                  <input type="hidden" name="expectedVersion" value={bill.invoice.version} />
                  <h4 className="text-lg font-bold">Void this invoice</h4>
                  <p className="text-sm">Possible only while no reported or verified payment remains and the booking is still confirmed. The invoice is kept as void.</p>
                  <div>
                    <label htmlFor="void-reason" className={labelClass}>Reason (required)</label>
                    <input id="void-reason" name="reason" maxLength={500} className={inputClass} />
                  </div>
                  <button type="submit" className={secondaryButtonClass}>Void invoice</button>
                </form>
              </>
            ) : null}
          </div>
        ))}
        {!issued && invoices.length > 0 && open ? (
          <form action={reissueInvoiceAction} className="max-w-xl space-y-3" aria-label="Reissue invoice">
            {bookingOnly}
            <p className="text-sm">Issues a new invoice from the accepted quote totals. Nothing is recalculated.</p>
            <div>
              <label htmlFor="re-reason" className={labelClass}>Reason (required)</label>
              <input id="re-reason" name="reason" maxLength={500} className={inputClass} />
            </div>
            <button type="submit" className={secondaryButtonClass}>Reissue invoice</button>
          </form>
        ) : null}
      </section>

      <section aria-labelledby="lines-heading" className={panelClass}>
        <h2 id="lines-heading" className="mb-3 text-xl font-bold">Booked lines</h2>
        <ul className="list-disc pl-5">
          {booking.lines.map((l) => (
            <li key={l.id} className="break-words">{l.bookedQuantity} unit(s) {l.unitKeys.join(", ")} · {l.startDate} to {l.endDate} · {formatGhs(l.amountPesewas)}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="incidents-heading" className={panelClass}>
        <h2 id="incidents-heading" className="mb-3 text-xl font-bold">Incidents on these placements</h2>
        {ops.incidents.length === 0 ? <p data-testid="no-incidents">No incidents recorded.</p> : (
          <ul className="divide-y divide-midnight/15" data-testid="incident-list">
            {ops.incidents.map((inc, i) => (
              <li key={inc.id} className="space-y-2 py-3">
                <p className="break-words font-semibold">{inc.state === "OPEN" ? "Open" : "Resolved"} · opened {formatDateTime(inc.openedAt)}</p>
                <p className="break-words text-sm">Cause: {inc.cause}{inc.response ? ` · Response: ${inc.response}` : ""}{inc.makegoodDecision ? ` · Make-good: ${inc.makegoodDecision.toLowerCase()}` : ""}</p>
                {inc.state === "OPEN" ? (
                  <form action={resolveIncidentAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label={`Resolve incident ${i + 1}`}>
                    {bookingOnly}
                    <input type="hidden" name="incidentId" value={inc.id} />
                    <input type="hidden" name="expectedVersion" value={inc.version} />
                    <div className="min-w-0">
                      <label htmlFor={`i-${i}-resp`} className={labelClass}>Response taken</label>
                      <input id={`i-${i}-resp`} name="response" maxLength={1000} className={inputClass} />
                    </div>
                    <div className="min-w-0">
                      <label htmlFor={`i-${i}-mg`} className={labelClass}>Make-good decision</label>
                      <select id={`i-${i}-mg`} name="makegoodDecision" className={inputClass} defaultValue="NONE">
                        <option value="NONE">None</option>
                        <option value="MAKEGOOD">Make-good</option>
                        <option value="CREDIT">Credit</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2"><button type="submit" className={secondaryButtonClass}>Resolve incident</button></div>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {open ? (
          <form action={openIncidentAction} className="mt-4 grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Open incident">
            {bookingOnly}
            <h3 className="text-lg font-bold sm:col-span-2">Open an incident</h3>
            <p className="text-sm sm:col-span-2">An open incident blocks new holds, scheduling and activation on the placement, and marks live bookings as blocked until it is resolved.</p>
            <div className="min-w-0">
              <label htmlFor="inc-placement" className={labelClass}>Placement</label>
              <select id="inc-placement" name="placementId" className={inputClass}>
                {placements.map((l) => <option key={l.placementId} value={l.placementId}>{l.unitKeys.join(", ")} (placement {l.placementId.slice(0, 8)})</option>)}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="inc-cause" className={labelClass}>Cause</label>
              <input id="inc-cause" name="cause" maxLength={1000} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="inc-from" className={labelClass}>Affected from (optional)</label>
              <input id="inc-from" name="affectedFrom" type="datetime-local" className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="inc-to" className={labelClass}>Affected until (optional)</label>
              <input id="inc-to" name="affectedTo" type="datetime-local" className={inputClass} />
            </div>
            <div className="min-w-0 sm:col-span-2">
              <label htmlFor="inc-response" className={labelClass}>Response so far (optional)</label>
              <input id="inc-response" name="response" maxLength={1000} className={inputClass} />
            </div>
            <div className="sm:col-span-2"><button type="submit" className={secondaryButtonClass}>Open incident</button></div>
          </form>
        ) : null}
      </section>

      {cancelOffered ? (
        <section aria-labelledby="cancel-heading" className={panelClass}>
          <h2 id="cancel-heading" className="mb-2 text-xl font-bold">Cancel booking</h2>
          <p className="mb-3 max-w-2xl">Releases only future reserved dates, from tomorrow (Accra time). Dates already delivered or elapsed stay committed. Record how money is handled; Keryx moves none. Refunds and credits are recorded on the payment above.</p>
          <form action={cancelBookingAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Cancel booking">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={keys.cancel} />
            <div className="min-w-0">
              <label htmlFor="cx-fin" className={labelClass}>Financial handling</label>
              <select id="cx-fin" name="financialHandling" className={inputClass} defaultValue="NO_REFUND_DUE">
                {Object.entries(FINANCIAL_WORDS).map(([value, word]) => <option key={value} value={value}>{word}</option>)}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="cx-amt" className={labelClass}>Amount in pesewas (refund or credit only)</label>
              <input id="cx-amt" name="amountPesewas" inputMode="numeric" className={inputClass} />
            </div>
            <div className="min-w-0 sm:col-span-2">
              <label htmlFor="cx-reason" className={labelClass}>Reason (required)</label>
              <input id="cx-reason" name="reason" maxLength={500} className={inputClass} />
            </div>
            <div className="min-w-0 sm:col-span-2">
              <label htmlFor="cx-retain" className="flex items-start gap-2">
                <input id="cx-retain" type="checkbox" name="retainFundsAcknowledged" className="mt-1" />
                <span>No refund is due even though verified payments are held (required when handling is &quot;no refund due&quot; and money is held)</span>
              </label>
            </div>
            <div className="sm:col-span-2"><button type="submit" className={secondaryButtonClass}>{TARGET_WORDS.CANCELLED}</button></div>
          </form>
        </section>
      ) : null}

      {ops.cancellation ? (
        <section aria-labelledby="cancelled-heading" className={panelClass} data-testid="cancellation-record">
          <h2 id="cancelled-heading" className="mb-2 text-xl font-bold">Cancellation</h2>
          <p className="break-words">
            {FINANCIAL_WORDS[ops.cancellation.financialHandling] ?? ops.cancellation.financialHandling}
            {ops.cancellation.amountPesewas ? ` ${formatGhs(ops.cancellation.amountPesewas)}` : ""} · reason: {ops.cancellation.reason}
          </p>
          {ops.cancellation.refundTracking ? (
            <p
              role={ops.cancellation.refundTracking.state === "SETTLED" ? "status" : "alert"}
              data-testid="refund-reminder"
              data-state={ops.cancellation.refundTracking.state}
              className="mt-2 rounded-lg border-2 border-midnight bg-white p-3 font-semibold"
            >
              {ops.cancellation.refundTracking.state === "SETTLED"
                ? `The ${ops.cancellation.refundTracking.kind === "CREDIT" ? "credit" : "refund"} records match the declared ${formatGhs(ops.cancellation.refundTracking.declaredPesewas)}.`
                : ops.cancellation.refundTracking.state === "EXCEEDS"
                  ? `The recorded ${ops.cancellation.refundTracking.kind === "CREDIT" ? "credits" : "refunds"} (${formatGhs(ops.cancellation.refundTracking.recordedPesewas)}) are more than the declared ${formatGhs(ops.cancellation.refundTracking.declaredPesewas)}. Review the invoice adjustments.`
                  : `Reminder: record the ${ops.cancellation.refundTracking.kind === "CREDIT" ? "credit" : "refund"} on the invoice. ${formatGhs(ops.cancellation.refundTracking.outstandingPesewas)} of the declared ${formatGhs(ops.cancellation.refundTracking.declaredPesewas)} is not yet recorded. Nothing is paid by this system.`}
            </p>
          ) : null}
          <p data-testid="cancellation-release" className="mt-1">
            Dates released from {ops.cancellation.releaseFrom}: {ops.cancellation.releasedReservations} reservation(s) released, {ops.cancellation.keptReservations} kept committed. History is kept.
          </p>
        </section>
      ) : null}

      <section aria-labelledby="delivery-heading" className={panelClass} data-testid="delivery-section">
        <h2 id="delivery-heading" className="mb-2 text-xl font-bold">Delivery</h2>
        <p className="mb-3 max-w-2xl">Wall evidence is dated photos reviewed by staff. Screen delivery comes from imported device logs on <Link href="/admin/delivery" className={linkClass}>Delivery</Link>. Reports state plays and documented downtime only, never viewers, impressions or sales.</p>
        {dNotice ? <p role="status" data-testid="delivery-notice" className="mb-3 rounded-lg border-2 border-teal bg-white p-3 font-semibold">{dNotice}</p> : null}
        {dCode ? <p role="alert" data-testid="delivery-error" className="mb-3 rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{DELIVERY_ERRORS[dCode] ?? "Something went wrong. Try again."}</p> : null}

        {wallLines.length > 0 ? (
          <div className="mb-6" data-testid="evidence-block">
            <h3 className="mb-2 text-lg font-bold">Wall evidence</h3>
            {delivery.evidence.length === 0 ? (
              <p data-testid="evidence-empty">No evidence has been recorded yet.</p>
            ) : (
              <ul className="divide-y divide-midnight/15" data-testid="evidence-list">
                {delivery.evidence.map((e) => (
                  <li key={e.id} className="space-y-2 py-3" data-testid="evidence-item">
                    <p className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-semibold">{EVIDENCE_KIND_WORDS[e.kind] ?? e.kind} · taken {formatDateTime(e.capturedAt)}</span>
                      <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold" data-testid="evidence-status">{e.statusLabel}</span>
                    </p>
                    <p className="break-words text-sm">Location checked by: {e.locationVerificationMethod.toLowerCase().replaceAll("_", " ")} · rights acknowledged {e.rightsAckAt ? "yes" : "no"}</p>
                    {e.rejectionReason ? <p className="break-words text-sm">Rejected: {e.rejectionReason}</p> : null}
                    {/* Staff-only stream of the verified photo (nosniff, no-store). */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/v1/admin/evidence/${e.id}/download`} alt={`${EVIDENCE_KIND_WORDS[e.kind] ?? "Wall"} evidence photo`} className="max-h-48 max-w-full rounded border border-midnight/30 bg-white" />
                    {e.status === "PENDING" ? (
                      <div className="flex flex-wrap items-end gap-3">
                        <form action={reviewEvidenceAction} aria-label={`Accept evidence ${e.id.slice(0, 8)}`}>
                          {bookingOnly}
                          <input type="hidden" name="evidenceId" value={e.id} />
                          <input type="hidden" name="expectedVersion" value={e.version} />
                          <input type="hidden" name="decision" value="ACCEPT" />
                          <button type="submit" className={primaryButtonClass}>Accept evidence</button>
                        </form>
                        <form action={reviewEvidenceAction} aria-label={`Reject evidence ${e.id.slice(0, 8)}`} className="flex flex-wrap items-end gap-3">
                          {bookingOnly}
                          <input type="hidden" name="evidenceId" value={e.id} />
                          <input type="hidden" name="expectedVersion" value={e.version} />
                          <input type="hidden" name="decision" value="REJECT" />
                          <div>
                            <label htmlFor={`ev-${e.id}-reason`} className={labelClass}>Reason for rejecting</label>
                            <input id={`ev-${e.id}-reason`} name="reason" maxLength={500} className={inputClass} />
                          </div>
                          <button type="submit" className={secondaryButtonClass}>Reject evidence</button>
                        </form>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {evidenceOpen ? (
              <div className="mt-4">
                <h4 className="mb-2 font-bold">Record new evidence</h4>
                <EvidenceUpload bookingId={booking.id} lines={wallLines.map((l) => ({ id: l.id, label: lineLabel(l) }))} />
              </div>
            ) : <p className="mt-3">Evidence can be recorded once the booking is scheduled, live or completed.</p>}
          </div>
        ) : null}

        {screenLines.length > 0 ? (
          <p className="mb-6" data-testid="expected-devices">
            {delivery.expectedDevices.length === 0 ? "No device is mapped to this booking's screen placements yet, so log coverage cannot be judged." : `Expected devices: ${delivery.expectedDevices.join(", ")}.`}
          </p>
        ) : null}

        <div data-testid="reports-block">
          <h3 className="mb-2 text-lg font-bold">Reports</h3>
          {delivery.reports.length === 0 ? <p data-testid="reports-empty">No report drafts or revisions yet.</p> : (
            <ul className="space-y-4" data-testid="report-list">
              {delivery.reports.map((r) => (
                <li key={r.id} className="rounded-md border border-midnight/20 p-3" data-testid="report-item">
                  <p className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold">Revision {r.revision} · {r.periodStart} to {r.periodEnd}</span>
                    <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold" data-testid="report-status">{r.status === "PUBLISHED" ? "Published" : "Draft"}</span>
                  </p>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
                      <caption className="sr-only">Figures for revision {r.revision}</caption>
                      <thead>
                        <tr>
                          <th scope="col" className="border-b-2 border-midnight/30 py-1 pr-3">Figure</th>
                          <th scope="col" className="border-b-2 border-midnight/30 py-1 pr-3">Value</th>
                          <th scope="col" className="border-b-2 border-midnight/30 py-1 pr-3">Status</th>
                          <th scope="col" className="border-b-2 border-midnight/30 py-1">Basis</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reportRows(r).map((row) => (
                          <tr key={`${row.section}-${row.label}`}>
                            <th scope="row" className="border-b border-midnight/15 py-1 pr-3 align-top font-semibold">{row.label}</th>
                            <td className="border-b border-midnight/15 py-1 pr-3 align-top">{row.value}</td>
                            <td className="border-b border-midnight/15 py-1 pr-3 align-top">{row.status}</td>
                            <td className="border-b border-midnight/15 py-1 align-top break-words">{row.basis}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {r.status === "DRAFT" ? (
                    <form action={publishReportAction} aria-label={`Publish revision ${r.revision}`} className="mt-3">
                      {bookingOnly}
                      <input type="hidden" name="reportId" value={r.id} />
                      <input type="hidden" name="expectedVersion" value={r.version} />
                      <button type="submit" className={primaryButtonClass}>Publish revision {r.revision}</button>
                      <span className="ml-3 text-sm">A published revision cannot change. Corrections are new revisions.</span>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {reportsOpen ? (
            <form action={createReportDraftAction} aria-label="Create report draft" className="mt-4 grid max-w-3xl gap-4 sm:grid-cols-2">
              {bookingOnly}
              <h4 className="font-bold sm:col-span-2">Create a report draft</h4>
              <div className="min-w-0">
                <label htmlFor="rp-start" className={labelClass}>Period starts (date)</label>
                <input id="rp-start" name="periodStart" type="date" defaultValue={booking.startDate} className={inputClass} />
              </div>
              <div className="min-w-0">
                <label htmlFor="rp-end" className={labelClass}>Period ends (date, not included)</label>
                <input id="rp-end" name="periodEnd" type="date" defaultValue={booking.endDate} className={inputClass} />
              </div>
              {screenLines.length > 0 ? (
                <>
                  <div className="min-w-0 sm:col-span-2"><p className="text-sm">Screen figures need the actual loop length and the operating hours. Leave them empty if unknown: the figures then show as unavailable.</p></div>
                  <div className="min-w-0">
                    <label htmlFor="rp-loop" className={labelClass}>Actual loop length in seconds (optional)</label>
                    <input id="rp-loop" name="loopSeconds" inputMode="numeric" className={inputClass} />
                  </div>
                  <div className="min-w-0" />
                  <div className="min-w-0">
                    <label htmlFor="rp-ws" className={labelClass}>Operating window from (date, optional)</label>
                    <input id="rp-ws" name="winStartDate" type="date" className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="rp-we" className={labelClass}>Operating window to (date, not included)</label>
                    <input id="rp-we" name="winEndDate" type="date" className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="rp-wst" className={labelClass}>Daily start time (HH:MM)</label>
                    <input id="rp-wst" name="winStartTime" className={inputClass} placeholder="06:00" />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="rp-wet" className={labelClass}>Daily end time (HH:MM)</label>
                    <input id="rp-wet" name="winEndTime" className={inputClass} placeholder="22:00" />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="rp-ap" className={labelClass}>Vendor aggregate plays (optional)</label>
                    <input id="rp-ap" name="aggPlays" inputMode="numeric" className={inputClass} />
                  </div>
                  <div className="min-w-0">
                    <label htmlFor="rp-am" className={labelClass}>How the vendor counted</label>
                    <input id="rp-am" name="aggMethod" maxLength={300} className={inputClass} />
                  </div>
                  <div className="min-w-0 sm:col-span-2">
                    <label htmlFor="rp-ac" className={labelClass}>What the aggregate covers</label>
                    <input id="rp-ac" name="aggCoverage" maxLength={300} className={inputClass} />
                  </div>
                </>
              ) : null}
              <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>Create report draft</button></div>
            </form>
          ) : <p className="mt-3">Reports can be drafted once the booking is live or completed.</p>}
        </div>
      </section>

      <section aria-labelledby="renewals-heading" className={panelClass} data-testid="renewal-requests">
        <h2 id="renewals-heading" className="mb-2 text-xl font-bold">Renewal requests</h2>
        <p className="mb-3 max-w-2xl text-sm">A customer asks to renew from the portal. It is a request only. Starting a renewal quote creates a new empty draft: no price, date or capacity is copied from this booking.</p>
        {query.serror ? <p role="alert" className="mb-3 rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{SETTLEMENT_ERRORS[first(query.serror) ?? ""] ?? "Something went wrong. Try again."}</p> : null}
        {renewals.length === 0 ? <p data-testid="renewals-none">No renewal requests for this booking.</p> : (
          <ul className="divide-y divide-midnight/15">
            {renewals.map((r) => (
              <li key={r.leadId} className="space-y-2 py-3" data-testid="renewal-row">
                <p className="break-words">
                  <Link href={`/admin/leads/${r.leadId}`} className={`${linkClass} break-all`}>{r.leadReference}</Link> · {r.leadState.toLowerCase()} · requested {formatDateTime(new Date(r.createdAt))}
                </p>
                {r.quote ? (
                  <p>Renewal quote: <Link href={`/admin/quotes/${r.quote.id}`} className={`${linkClass} break-all`}>{r.quote.reference}</Link> ({r.quote.status.toLowerCase()})</p>
                ) : ["NEW", "CONTACTED", "QUALIFIED"].includes(r.leadState) ? (
                  <form action={startRenewalQuoteAction} aria-label={`Start renewal quote for ${r.leadReference}`}>
                    <input type="hidden" name="leadId" value={r.leadId} />
                    <button type="submit" className={secondaryButtonClass}>Start renewal quote</button>
                  </form>
                ) : <p>This request is closed.</p>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="timeline-heading" className={panelClass}>
        <h2 id="timeline-heading" className="mb-3 text-xl font-bold">Audit timeline</h2>
        {timeline.length === 0 ? <p>No events yet.</p> : (
          <ol className="divide-y divide-midnight/15" data-testid="timeline">
            {timeline.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <span className="break-all font-semibold">{e.action}</span>
                <span className="text-sm">{formatDateTime(e.occurredAt)} · {e.actorType.toLowerCase()}</span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
