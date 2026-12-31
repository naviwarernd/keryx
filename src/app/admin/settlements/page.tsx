import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDateTime } from "@/components/admin/format";
import { formatGhs } from "@/components/admin/quote-text";
import { STATUS_WORDS } from "@/components/admin/settlement-text";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listSites } from "@/modules/catalog/service";
import { isUuid } from "@/modules/leads/query";
import { listSettlementsAdmin } from "@/modules/settlements/service";

export const metadata: Metadata = { title: "Settlements", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function SettlementsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const siteRaw = first(query.siteId) ?? "";
  const periodRaw = first(query.period) ?? "";
  const statusRaw = first(query.status) ?? "";
  const filter = {
    ...(isUuid(siteRaw) ? { siteId: siteRaw } : {}),
    ...(/^\d{4}-(0[1-9]|1[0-2])$/.test(periodRaw) ? { period: periodRaw } : {}),
    ...(["DRAFT", "APPROVED", "PAID"].includes(statusRaw) ? { status: statusRaw as "DRAFT" | "APPROVED" | "PAID" } : {}),
  };
  const db = getDb();
  let rows: Awaited<ReturnType<typeof listSettlementsAdmin>>;
  let sites: Awaited<ReturnType<typeof listSites>>;
  try {
    [rows, sites] = await Promise.all([listSettlementsAdmin(db, staff, filter), listSites(db, staff)]);
  } catch (error) {
    if (error instanceof AdminError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) notFound();
    throw error;
  }

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Settlements</h1>
      <p className="max-w-2xl">
        Host statements are worked out per site and calendar month from verified screen receipts. They are prepared manually. No transfer is made by this system, hosts have no login, and nothing is sent to them.
      </p>
      <p className="max-w-2xl rounded-lg border-2 border-midnight bg-white p-3 text-sm" data-testid="settlement-share-note">
        The host share is never suggested by this software. Enter it from the signed agreement on the site&apos;s agreements page before creating a statement.
      </p>
      <p>
        <Link href="/admin/settlements/new" className={primaryButtonClass}>New statement</Link>
      </p>

      <form method="get" className={`${panelClass} grid gap-4 sm:grid-cols-4`} aria-label="Filter statements">
        <div className="min-w-0">
          <label htmlFor="f-site" className={labelClass}>Site</label>
          <select id="f-site" name="siteId" defaultValue={filter.siteId ?? ""} className={inputClass}>
            <option value="">All sites</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.internalName}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor="f-period" className={labelClass}>Month</label>
          <input id="f-period" name="period" type="month" defaultValue={filter.period ?? ""} className={inputClass} />
        </div>
        <div className="min-w-0">
          <label htmlFor="f-status" className={labelClass}>State</label>
          <select id="f-status" name="status" defaultValue={filter.status ?? ""} className={inputClass}>
            <option value="">All states</option>
            <option value="DRAFT">Draft</option>
            <option value="APPROVED">Approved</option>
            <option value="PAID">Paid (manual record)</option>
          </select>
        </div>
        <div className="flex items-end gap-3">
          <button type="submit" className={secondaryButtonClass}>Apply filters</button>
        </div>
      </form>

      <section aria-labelledby="list-heading" className={panelClass}>
        <h2 id="list-heading" className="mb-3 text-xl font-bold">Statements</h2>
        {rows.length === 0 ? (
          <p data-testid="settlements-empty">No statements match. Nothing has been calculated or paid out.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] border-collapse text-left text-sm" data-testid="settlement-table">
              <caption className="sr-only">Host statements, newest first</caption>
              <thead>
                <tr>
                  {["Site", "Month", "Revision", "State", "Share base", "Share", "Amount due", "Created"].map((h) => <th key={h} scope="col" className="border-b-2 border-midnight/30 py-2 pr-3">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} data-testid="settlement-row">
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">
                      <Link href={`/admin/settlements/${r.id}`} className={`${linkClass} break-words`}>{r.siteName ?? "Site"}</Link>
                    </td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{r.periodStart.slice(0, 7)}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{r.revision}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{STATUS_WORDS[r.status] ?? r.status}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{formatGhs(r.attributableReceiptsPesewas)}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{(r.shareBps / 100).toFixed(2)}%</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{formatGhs(r.amountDuePesewas)}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{formatDateTime(new Date(r.createdAt))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="agreements-heading" className={panelClass}>
        <h2 id="agreements-heading" className="mb-3 text-xl font-bold">Host agreements</h2>
        <p className="mb-3 max-w-2xl">Record the host share from the signed agreement, per site. Each save adds a new version. Earlier versions are never edited.</p>
        {sites.length === 0 ? (
          <p>No sites exist yet.</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5" data-testid="agreement-sites">
            {sites.map((s) => (
              <li key={s.id}><Link href={`/admin/settlements/agreements/${s.id}`} className={`${linkClass} break-words`}>{s.internalName}</Link></li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
