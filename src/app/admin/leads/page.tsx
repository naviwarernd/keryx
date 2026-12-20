import type { Metadata } from "next";
import Link from "next/link";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDate, formatDateTime, label } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { notificationSummaryForLeads, type LeadNotificationSummary } from "@/modules/notifications/admin-service";
import { countMatchingLeads, listLeads } from "@/modules/leads/admin-service";
import { LEAD_STATES, LEAD_TYPES } from "@/modules/leads/constants";
import { exportTruncationNotice } from "@/modules/leads/export-notice";
import { decodeCursor, encodeCursor, parseLeadListQuery, type LeadFilters } from "@/modules/leads/query";

export const metadata: Metadata = { title: "Leads", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const MAX_TRAIL = 40;

/** Earlier pages are remembered as a dot separated list of cursors, so "Previous" needs no server state. */
function readTrail(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(".")
    .slice(0, MAX_TRAIL)
    .map((part) => (part === "_" ? "" : part))
    .filter((part) => part === "" || decodeCursor(part) !== null);
}
const writeTrail = (trail: string[]) => trail.map((part) => part || "_").join(".");

function href(filters: LeadFilters, extra: { cursor?: string; trail?: string[] }): string {
  const params = new URLSearchParams();
  if (filters.type) params.set("type", filters.type);
  if (filters.state) params.set("state", filters.state);
  if (filters.unreadNew) params.set("unreadNew", "true");
  if (filters.q) params.set("q", filters.q);
  if (extra.cursor) params.set("cursor", extra.cursor);
  if (extra.trail?.length) params.set("trail", writeTrail(extra.trail));
  const qs = params.toString();
  return qs ? `/admin/leads?${qs}` : "/admin/leads";
}

function MailBadge({ summary }: { summary: LeadNotificationSummary | undefined }) {
  const text = !summary ? "No email" : summary.failed > 0 ? "Email failed" : summary.pending > 0 ? "Email pending" : "Email sent";
  return <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm">{text}</span>;
}

function StateBadge({ state }: { state: string }) {
  return <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold">{label(state)}</span>;
}

export default async function LeadsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requirePageStaff();
  const raw = await searchParams;
  const parsed = parseLeadListQuery(raw);

  const form = (
    <form method="get" action="/admin/leads" className={`${panelClass} grid gap-4 sm:grid-cols-2 lg:grid-cols-4`} aria-label="Filter leads">
      <div>
        <label htmlFor="f-type" className={labelClass}>Type</label>
        <select id="f-type" name="type" defaultValue={first(raw.type) ?? ""} className={inputClass}>
          <option value="">All types</option>
          {LEAD_TYPES.map((t) => <option key={t} value={t}>{label(t)}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="f-state" className={labelClass}>State</label>
        <select id="f-state" name="state" defaultValue={first(raw.state) ?? ""} className={inputClass}>
          <option value="">All states</option>
          {LEAD_STATES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
        </select>
      </div>
      <div className="sm:col-span-2">
        <label htmlFor="f-q" className={labelClass}>Search name, organization, reference or email</label>
        <input id="f-q" name="q" type="search" maxLength={100} defaultValue={first(raw.q) ?? first(raw.search) ?? ""} className={inputClass} />
      </div>
      <div className="flex items-center gap-2">
        <input id="f-unread" name="unreadNew" type="checkbox" value="true" defaultChecked={first(raw.unreadNew) === "true" || first(raw.unreadNew) === "1"} className="h-5 w-5" />
        <label htmlFor="f-unread" className="font-semibold">Unread (state New) only</label>
      </div>
      <div className="flex flex-wrap gap-3 sm:col-span-2 lg:col-span-3 lg:justify-end">
        <button type="submit" className={primaryButtonClass}>Apply filters</button>
        <Link href="/admin/leads" className={secondaryButtonClass}>Clear filters</Link>
      </div>
    </form>
  );

  if (!parsed.ok) {
    return (
      <div className="space-y-6">
        <h1 className="text-3xl font-bold sm:text-4xl">Leads</h1>
        {form}
        <div role="alert" className="rounded-lg border-2 border-midnight bg-white p-4">
          <h2 className="mb-1 text-lg font-bold">These filters cannot be applied</h2>
          <p>
            Check {Object.keys(parsed.fields).join(", ")} and try again, or <Link href="/admin/leads" className={linkClass}>clear all filters</Link>.
          </p>
        </div>
      </div>
    );
  }

  const { filters, cursor } = parsed.data;
  const { items, nextCursor } = await listLeads(getDb(), staff, parsed.data);
  const mail = await notificationSummaryForLeads(getDb(), staff, items.map((l) => l.id));
  const trail = readTrail(first(raw.trail));
  const currentCursor = cursor ? encodeCursor(cursor) : "";
  const previous = trail.length > 0 ? href(filters, { cursor: trail[trail.length - 1] || undefined, trail: trail.slice(0, -1) }) : null;
  const next = nextCursor ? href(filters, { cursor: nextCursor, trail: [...trail, currentCursor] }) : null;
  const truncation = exportTruncationNotice(await countMatchingLeads(getDb(), staff, filters));
  const exportHref = `/api/v1/admin/leads/export${href(filters, {}).replace("/admin/leads", "")}`;
  const filtered = Boolean(filters.type || filters.state || filters.unreadNew || filters.q);

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Leads</h1>
      {form}

      <p>
        <a href={exportHref} className={linkClass} data-testid="export-link">Download CSV of these leads</a>
      </p>
      {truncation ? <p role="note" className={panelClass} data-testid="export-truncated">{truncation}</p> : null}

      {items.length === 0 ? (
        <section aria-labelledby="empty-heading" className={panelClass}>
          <h2 id="empty-heading" className="mb-2 text-xl font-bold">{filtered ? "No leads match these filters" : "No leads yet"}</h2>
          {filtered ? (
            <p>Try a different search, or <Link href="/admin/leads" className={linkClass}>clear the filters</Link> to see every lead.</p>
          ) : (
            <p>Enquiries from the quote and partner forms appear here. Open the <Link href="/request-quote" className={linkClass}>quote form</Link> to send a test enquiry.</p>
          )}
        </section>
      ) : (
        <>
          <table className="hidden w-full border-collapse text-left lg:table">
            <caption className="sr-only">Leads, newest first</caption>
            <thead>
              <tr className="border-b-2 border-midnight text-sm">
                <th scope="col" className="py-2 pr-3">Reference</th>
                <th scope="col" className="py-2 pr-3">Contact</th>
                <th scope="col" className="py-2 pr-3">Type</th>
                <th scope="col" className="py-2 pr-3">State</th>
                <th scope="col" className="py-2 pr-3">Interest</th>
                <th scope="col" className="py-2 pr-3">Notification</th>
                <th scope="col" className="py-2 pr-3">Follow-up</th>
                <th scope="col" className="py-2">Received</th>
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.id} className="border-b border-midnight/15 align-top">
                  <th scope="row" className="py-3 pr-3 font-semibold">
                    <Link href={`/admin/leads/${l.id}`} className={linkClass}>{l.reference}</Link>
                  </th>
                  <td className="py-3 pr-3 break-words">{l.name}<br /><span className="text-sm">{l.organization}</span></td>
                  <td className="py-3 pr-3">{label(l.type)}</td>
                  <td className="py-3 pr-3"><StateBadge state={l.state} /></td>
                  <td className="py-3 pr-3">{label(l.productInterest)}{l.area ? <><br /><span className="text-sm">{l.area}</span></> : null}</td>
                  <td className="py-3 pr-3"><MailBadge summary={mail.get(l.id)} /></td>
                  <td className="py-3 pr-3">{formatDate(l.followUpAt)}</td>
                  <td className="py-3">{formatDateTime(l.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <ul className="space-y-3 lg:hidden" aria-label="Leads, newest first">
            {items.map((l) => (
              <li key={l.id} className={panelClass}>
                <p className="flex flex-wrap items-center justify-between gap-2">
                  <Link href={`/admin/leads/${l.id}`} className={linkClass}>{l.reference}</Link>
                  <StateBadge state={l.state} />
                </p>
                <p className="mt-2 break-words font-semibold">{l.name}</p>
                <p className="break-words text-sm">{l.organization}</p>
                <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                  <div><dt className="font-semibold">Type</dt><dd>{label(l.type)}</dd></div>
                  <div><dt className="font-semibold">Interest</dt><dd>{label(l.productInterest)}</dd></div>
                  <div><dt className="font-semibold">Notification</dt><dd><MailBadge summary={mail.get(l.id)} /></dd></div>
                  <div><dt className="font-semibold">Follow-up</dt><dd>{formatDate(l.followUpAt)}</dd></div>
                  <div><dt className="font-semibold">Received</dt><dd>{formatDateTime(l.createdAt)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}

      {previous || next ? (
        <nav aria-label="Pagination" className="flex flex-wrap items-center justify-between gap-3">
          {previous ? <Link href={previous} rel="prev" className={secondaryButtonClass}>Previous page</Link> : <span />}
          {next ? <Link href={next} rel="next" className={secondaryButtonClass}>Next page</Link> : null}
        </nav>
      ) : null}
    </div>
  );
}
