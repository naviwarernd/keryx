import type { Metadata } from "next";
import Link from "next/link";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDateTime } from "@/components/admin/format";
import { QUOTE_ERRORS, STATUS_WORDS, formatGhs } from "@/components/admin/quote-text";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { QUOTE_STATUSES } from "@/db/schema/commercial";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listQuotes } from "@/modules/quotes/service";
import { CONDITIONAL_LABEL } from "@/modules/quotes/types";
import { expireDueAction } from "./actions";

export const metadata: Metadata = { title: "Quotes", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function QuotesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const status = first(query.status);
  const q = first(query.q)?.slice(0, 40);
  const code = first(query.error);
  let quotes: Awaited<ReturnType<typeof listQuotes>> = [];
  let filterError = false;
  try {
    quotes = await listQuotes(getDb(), staff, { ...(status ? { status } : {}), ...(q ? { q } : {}) });
  } catch (error) {
    if (error instanceof AdminError && error.code === "VALIDATION_ERROR") filterError = true;
    else throw error;
  }
  const expired = first(query.notice) === "expired";
  const counts = (key: string) => (/^\d{1,6}$/.test(first(query[key]) ?? "") ? first(query[key]) : "0");

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h1 className="text-3xl font-bold sm:text-4xl">Quotes</h1>
        <Link href="/admin/quotes/new" className={primaryButtonClass}>New quote</Link>
      </div>
      <p className="max-w-2xl">
        Quotes carry prices you enter by hand. A hold reserves units for a limited time; a booking exists only after written acceptance is recorded. Nothing here is sample data and nothing is sent to anyone automatically.
      </p>
      {code ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{QUOTE_ERRORS[code] ?? "Something went wrong. Try again."}</p> : null}
      {expired ? (
        <p role="status" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold" data-testid="expire-result">
          Expiry run finished: {counts("quotes")} quotes expired, {counts("holds")} holds released.
        </p>
      ) : null}
      {filterError ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">That filter is not valid.</p> : null}

      <form method="get" action="/admin/quotes" className={`${panelClass} grid gap-4 sm:grid-cols-3`} aria-label="Filter quotes">
        <div>
          <label htmlFor="f-status" className={labelClass}>Status</label>
          <select id="f-status" name="status" defaultValue={status ?? ""} className={inputClass}>
            <option value="">Any status</option>
            {QUOTE_STATUSES.map((s) => <option key={s} value={s}>{STATUS_WORDS[s] ?? s}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="f-q" className={labelClass}>Reference contains</label>
          <input id="f-q" name="q" maxLength={40} defaultValue={q ?? ""} className={inputClass} />
        </div>
        <div className="flex items-end"><button type="submit" className={secondaryButtonClass}>Apply filter</button></div>
      </form>

      <section aria-labelledby="list-heading" className={panelClass}>
        <h2 id="list-heading" className="mb-3 text-xl font-bold">All quotes</h2>
        {quotes.length === 0 ? (
          <p data-testid="quotes-empty">No quotes match. Create one with New quote.</p>
        ) : (
          <ul className="divide-y divide-midnight/15" data-testid="quote-list">
            {quotes.map((quote) => (
              <li key={quote.id} className="space-y-1 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={`/admin/quotes/${quote.id}`} className={`${linkClass} break-all`}>{quote.reference}</Link>
                  <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold">{STATUS_WORDS[quote.status] ?? quote.status}</span>
                </div>
                <p className="break-words text-sm">
                  {quote.organizationName} · {quote.lineCount} {quote.lineCount === 1 ? "line" : "lines"} · total {formatGhs(quote.totalPesewas)} · updated {formatDateTime(quote.updatedAt)}
                </p>
                {quote.conditional ? <p className="text-sm font-semibold">Conditional: {CONDITIONAL_LABEL}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="expire-heading" className={panelClass}>
        <h2 id="expire-heading" className="mb-2 text-xl font-bold">Expire due holds</h2>
        <p className="mb-3 max-w-2xl">Holds and quotes also expire when they are read or changed. Run this to release lapsed holds now. It reports counts only.</p>
        <form action={expireDueAction} aria-label="Expire due holds">
          <button type="submit" className={secondaryButtonClass}>Expire due holds</button>
        </form>
      </section>
    </div>
  );
}
