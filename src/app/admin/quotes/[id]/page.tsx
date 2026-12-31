import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDateTime } from "@/components/admin/format";
import { SETTLEMENT_NOTICES } from "@/components/admin/settlement-text";
import { fieldList, formatGhs, QUOTE_ERRORS, QUOTE_NOTICES, STATUS_WORDS } from "@/components/admin/quote-text";
import { QuoteLinesFields } from "@/components/admin/QuoteLinesFields";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listInventory } from "@/modules/inventory/service";
import { getQuote } from "@/modules/quotes/service";
import { CONDITIONAL_LABEL } from "@/modules/quotes/types";
import { getBookingForQuote } from "@/modules/reservations/service";
import {
  amendQuoteAction,
  closeQuoteAction,
  confirmQuoteAction,
  holdQuoteAction,
  linkQuoteAction,
  releaseHoldAction,
  sendQuoteAction,
  updateDraftAction,
} from "../actions";

export const metadata: Metadata = { title: "Quote", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const toLocalInput = (d: Date | null) => (d ? d.toISOString().slice(0, 16) : "");

export default async function QuoteDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  let detail: Awaited<ReturnType<typeof getQuote>>;
  try {
    detail = await getQuote(db, staff, id);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { quote, organization, lines, holds, timeline } = detail;
  const booking = quote.status === "ACCEPTED" ? await getBookingForQuote(db, staff, quote.id) : null;
  const draft = quote.status === "DRAFT";
  const sent = quote.status === "SENT";
  const placements = draft ? (await listInventory(db, staff)).map((p) => ({ id: p.placementId, title: p.title, format: p.format, siteTitle: p.siteTitle })) : [];
  const holdKey = randomUUID();
  const releaseKey = randomUUID();
  const confirmKey = randomUUID();

  const notice = QUOTE_NOTICES[first(query.notice) ?? ""] ?? SETTLEMENT_NOTICES[first(query.snotice) ?? ""];
  const code = first(query.error);
  const fields = fieldList(query.fields);
  const hasHold = holds.length > 0;
  const hidden = (
    <>
      <input type="hidden" name="quoteId" value={quote.id} />
      <input type="hidden" name="expectedVersion" value={quote.version} />
    </>
  );

  return (
    <div className="space-y-6">
      <p><Link href="/admin/quotes" className={linkClass}>Back to quotes</Link></p>
      <div>
        <h1 className="break-all text-3xl font-bold sm:text-4xl">{quote.reference}</h1>
        <p className="mt-1" data-testid="quote-status">
          {STATUS_WORDS[quote.status] ?? quote.status} · revision {quote.revision} · <Link href={`/admin/organizations/${organization.id}`} className={`${linkClass} break-words`}>{organization.displayName}</Link>
        </p>
        <p className="mt-1">
          Valid until {formatDateTime(quote.validUntil)} · hold lasts {quote.holdDurationHours} hours · total <strong data-testid="quote-total">{formatGhs(quote.totalPesewas)}</strong> (subtotal {formatGhs(quote.subtotalPesewas)}, tax {formatGhs(quote.taxPesewas)}, entered by you)
        </p>
        {quote.supersedesQuoteId ? <p className="mt-1"><Link href={`/admin/quotes/${quote.supersedesQuoteId}`} className={linkClass}>Previous revision</Link></p> : null}
        {quote.supersededByQuoteId ? <p className="mt-1"><Link href={`/admin/quotes/${quote.supersededByQuoteId}`} className={linkClass}>Newer revision</Link></p> : null}
      </div>
      {quote.conditional ? (
        <p data-testid="conditional-banner" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          Conditional quote: {CONDITIONAL_LABEL}. It cannot be held or confirmed, and no booking or payment request is created from it.
        </p>
      ) : null}
      {notice ? <p role="status" data-testid="quote-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? (
        <p role="alert" data-testid="quote-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {QUOTE_ERRORS[code] ?? "Something went wrong. Try again."}
          {fields.length ? ` Check: ${fields.join("; ")}.` : ""}
        </p>
      ) : null}

      {booking ? (
        <section aria-labelledby="booking-heading" className={panelClass} data-testid="booking-panel">
          <h2 id="booking-heading" className="mb-2 text-xl font-bold">Booking</h2>
          <p>
            Booking reference <strong data-testid="booking-reference">{booking.reference}</strong> · {booking.status.toLowerCase()} · {booking.startDate} to {booking.endDate} (end exclusive)
          </p>
          <ul className="mt-2 list-disc pl-5">
            {booking.lines.map((l) => (
              <li key={l.id}>{l.bookedQuantity} unit(s) {l.unitKeys.join(", ")} · {l.startDate} to {l.endDate} · {formatGhs(l.amountPesewas)}</li>
            ))}
          </ul>
          <p className="mt-2"><Link href={`/admin/bookings/${booking.id}`} className={linkClass}>Open the booking and invoice</Link></p>
          <p className="mt-2 text-sm">One invoice was issued when this booking was confirmed. No payment provider is connected: payments are recorded and verified by an admin.</p>
        </section>
      ) : null}

      {draft ? (
        <form action={updateDraftAction} className="space-y-6" aria-label="Edit draft quote">
          {hidden}
          <section aria-labelledby="terms-heading" className={`${panelClass} grid gap-4 sm:grid-cols-2`}>
            <h2 id="terms-heading" className="text-xl font-bold sm:col-span-2">Quote terms</h2>
            <div className="min-w-0">
              <label htmlFor="q-valid" className={labelClass}>Valid until (Accra time)</label>
              <input id="q-valid" name="validUntil" type="datetime-local" defaultValue={toLocalInput(quote.validUntil)} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="q-hours" className={labelClass}>Hold duration in hours</label>
              <input id="q-hours" name="holdDurationHours" inputMode="numeric" defaultValue={String(quote.holdDurationHours)} className={inputClass} />
            </div>
          </section>
          <section aria-labelledby="lines-heading" className={panelClass}>
            <h2 id="lines-heading" className="mb-3 text-xl font-bold">Lines</h2>
            <p className="mb-4 max-w-2xl">Saving replaces the lines with the rows below. Each line prices out as media + production - discount + tax.</p>
            <QuoteLinesFields placements={placements} lines={lines} rows={lines.length + 1} />
          </section>
          <button type="submit" className={primaryButtonClass}>Save draft</button>
        </form>
      ) : (
        <section aria-labelledby="lines-heading" className={panelClass}>
          <h2 id="lines-heading" className="mb-3 text-xl font-bold">Lines</h2>
          {lines.length === 0 ? (
            <p>This quote has no lines.</p>
          ) : (
            <ul className="divide-y divide-midnight/15" data-testid="line-list">
              {lines.map((l, i) => (
                <li key={l.id} className="space-y-1 py-3">
                  <p className="break-words font-semibold">Line {i + 1}: {l.format.toLowerCase()} x {l.quantity}, {l.startDate} to {l.endDate} (end exclusive)</p>
                  <p className="break-words text-sm">
                    Media {formatGhs(l.mediaPesewas)} + production {formatGhs(l.productionPesewas)} - discount {formatGhs(l.discountPesewas)} + tax {formatGhs(l.taxPesewas)}{l.taxLabel ? ` (${l.taxLabel})` : ""} = <strong>{formatGhs(l.amountPesewas)}</strong>
                  </p>
                  {l.conditional ? <p className="text-sm font-semibold">Conditional line: {CONDITIONAL_LABEL}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section aria-labelledby="holds-heading" className={panelClass}>
        <h2 id="holds-heading" className="mb-3 text-xl font-bold">Hold</h2>
        {hasHold ? (
          <>
            <p data-testid="hold-expiry" className="mb-2 font-semibold">
              Holding {holds.length} unit(s). Earliest expiry {formatDateTime(holds.map((h) => h.holdExpiresAt).sort((a, b) => a.getTime() - b.getTime())[0])} (Accra time).
            </p>
            <ul className="list-disc pl-5" data-testid="hold-list">
              {holds.map((h) => (
                <li key={`${h.lineId}-${h.unitKey}`}>{h.unitKey} · {h.startDate} to {h.endDate} · expires {formatDateTime(h.holdExpiresAt)}</li>
              ))}
            </ul>
          </>
        ) : (
          <p data-testid="no-hold">{quote.status === "ACCEPTED" ? "The hold became the booking above." : "No units are held for this quote."}</p>
        )}
        {sent && !quote.conditional && !hasHold ? (
          <form action={holdQuoteAction} className="mt-4" aria-label="Place hold">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={holdKey} />
            <button type="submit" className={primaryButtonClass}>Place hold</button>
          </form>
        ) : null}
        {sent && hasHold ? (
          <form action={releaseHoldAction} className="mt-4" aria-label="Release hold">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={releaseKey} />
            <button type="submit" className={secondaryButtonClass}>Release hold</button>
          </form>
        ) : null}
        {draft ? <p className="mt-3 text-sm">Send the quote first. A hold can only be placed on a sent quote.</p> : null}
        {sent && quote.conditional ? <p className="mt-3 text-sm">A conditional quote cannot be held: {CONDITIONAL_LABEL}.</p> : null}
      </section>

      {draft ? (
        <section aria-labelledby="send-heading" className={panelClass}>
          <h2 id="send-heading" className="mb-2 text-xl font-bold">Send</h2>
          <p className="mb-3 max-w-2xl">Marks the quote as sent and freezes its lines. Keryx does not email it or create a payment request. Save any edits first.</p>
          <form action={sendQuoteAction} aria-label="Send quote">
            {hidden}
            <button type="submit" className={primaryButtonClass}>Send quote</button>
          </form>
        </section>
      ) : null}

      {sent && !quote.conditional ? (
        <section aria-labelledby="confirm-heading" className={panelClass}>
          <h2 id="confirm-heading" className="mb-2 text-xl font-bold">Record acceptance and confirm</h2>
          <p className="mb-3 max-w-2xl">Needs the written acceptance and an unexpired hold. Confirming turns the hold into a booking in one step. Do not put personal data in the note.</p>
          <form action={confirmQuoteAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Confirm quote">
            {hidden}
            <input type="hidden" name="idempotencyKey" value={confirmKey} />
            <div className="min-w-0">
              <label htmlFor="c-terms" className={labelClass}>Terms version accepted</label>
              <input id="c-terms" name="termsVersion" maxLength={80} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="c-ref" className={labelClass}>Reference of the written acceptance</label>
              <input id="c-ref" name="contractRef" maxLength={160} className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="c-received" className={labelClass}>Acceptance received (Accra time)</label>
              <input id="c-received" name="acceptanceReceivedAt" type="datetime-local" step="1" className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="c-note" className={labelClass}>Note (optional)</label>
              <input id="c-note" name="note" maxLength={500} className={inputClass} />
            </div>
            <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>Confirm booking</button></div>
          </form>
        </section>
      ) : null}

      {draft || sent ? (
        <section aria-labelledby="close-heading" className={panelClass}>
          <h2 id="close-heading" className="mb-2 text-xl font-bold">Withdraw{sent ? " or mark declined" : ""}</h2>
          <p className="mb-3 max-w-2xl">Releases any hold. Dates that were already delivered are never freed. The reason is stored on the quote and is not copied to the audit log.</p>
          <form action={closeQuoteAction} className="max-w-xl space-y-4" aria-label="Withdraw quote">
            {hidden}
            <div className="min-w-0">
              <label htmlFor="x-reason" className={labelClass}>Reason</label>
              <input id="x-reason" name="reason" maxLength={500} className={inputClass} />
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="submit" name="status" value="WITHDRAWN" className={secondaryButtonClass}>Withdraw quote</button>
              {sent ? <button type="submit" name="status" value="DECLINED" className={secondaryButtonClass}>Mark declined</button> : null}
            </div>
          </form>
        </section>
      ) : null}

      {!draft && !quote.supersededByQuoteId ? (
        <section aria-labelledby="amend-heading" className={panelClass}>
          <h2 id="amend-heading" className="mb-2 text-xl font-bold">New revision</h2>
          <p className="mb-3 max-w-2xl">
            Creates a new draft copy with prices cleared for you to re-enter. {sent ? "The current sent quote is withdrawn and its hold released. " : ""}Accepted totals never change.
          </p>
          <form action={amendQuoteAction} aria-label="Create new revision">
            {hidden}
            <button type="submit" className={secondaryButtonClass}>Create new revision</button>
          </form>
        </section>
      ) : null}

      <section aria-labelledby="link-heading" className={panelClass}>
        <h2 id="link-heading" className="mb-2 text-xl font-bold">Links</h2>
        <p className="mb-3">
          {quote.leadId ? <>Linked lead: <Link href={`/admin/leads/${quote.leadId}`} className={linkClass}>open the lead</Link>.</> : "No lead is linked. Links are made only by you, never by matching contact details."}
        </p>
        <form action={linkQuoteAction} className="max-w-xl space-y-4" aria-label="Link lead or organization">
          {hidden}
          <div>
            <label htmlFor="l-lead" className={labelClass}>Lead id</label>
            <input id="l-lead" name="leadId" autoComplete="off" className={inputClass} />
          </div>
          {draft ? (
            <div className="min-w-0">
              <label htmlFor="l-org" className={labelClass}>Move to organization id (draft only)</label>
              <input id="l-org" name="organizationId" autoComplete="off" className={inputClass} />
            </div>
          ) : null}
          <div className="flex items-center gap-2">
            <input id="l-unlink" name="unlinkLead" type="checkbox" className="h-5 w-5" />
            <label htmlFor="l-unlink" className="font-semibold">Remove the lead link</label>
          </div>
          <button type="submit" className={secondaryButtonClass}>Save links</button>
        </form>
      </section>

      <section aria-labelledby="timeline-heading" className={panelClass}>
        <h2 id="timeline-heading" className="mb-3 text-xl font-bold">Audit timeline</h2>
        {timeline.length === 0 ? (
          <p>No events yet.</p>
        ) : (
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
