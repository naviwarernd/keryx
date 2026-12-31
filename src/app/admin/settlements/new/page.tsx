import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatGhs } from "@/components/admin/quote-text";
import { BLOCKER_WORDS, previousMonth, SETTLEMENT_ERRORS, SETTLEMENT_FIELD_WORDS, STATUS_WORDS } from "@/components/admin/settlement-text";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listSites } from "@/modules/catalog/service";
import { isUuid } from "@/modules/leads/query";
import { previewSettlement } from "@/modules/settlements/service";
import { createSettlementAction } from "../actions";

export const metadata: Metadata = { title: "New statement", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function NewSettlementPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const siteId = isUuid(first(query.siteId) ?? "") ? (first(query.siteId) as string) : "";
  const periodRaw = first(query.period) ?? "";
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(periodRaw) ? periodRaw : previousMonth();
  const db = getDb();
  let sites: Awaited<ReturnType<typeof listSites>>;
  let preview: Awaited<ReturnType<typeof previewSettlement>> | null = null;
  try {
    sites = await listSites(db, staff);
    if (siteId && sites.some((s) => s.id === siteId)) preview = await previewSettlement(db, staff, { siteId, period });
  } catch (error) {
    if (error instanceof AdminError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) notFound();
    throw error;
  }
  const code = first(query.serror);
  const fields = (first(query.sfields) ?? "").split(",").filter((f) => SETTLEMENT_FIELD_WORDS[f]).map((f) => SETTLEMENT_FIELD_WORDS[f]);
  const calc = preview?.calculation;
  const existing = preview?.existing ?? [];

  return (
    <div className="space-y-6">
      <p><Link href="/admin/settlements" className={linkClass}>Back to settlements</Link></p>
      <h1 className="text-3xl font-bold sm:text-4xl">New statement</h1>
      <p className="max-w-2xl">Choose a site and a finished calendar month (Accra time). The check below writes nothing. A draft is created only when nothing blocks it.</p>
      {code ? (
        <p role="alert" data-testid="settlement-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {SETTLEMENT_ERRORS[code] ?? "Something went wrong. Try again."}
          {fields.length ? ` Check: ${fields.join("; ")}.` : ""}
        </p>
      ) : null}

      <form method="get" className={`${panelClass} grid max-w-3xl gap-4 sm:grid-cols-3`} aria-label="Choose site and month">
        <div className="min-w-0 sm:col-span-2">
          <label htmlFor="n-site" className={labelClass}>Site</label>
          <select id="n-site" name="siteId" defaultValue={siteId} className={inputClass}>
            <option value="">Choose a site</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.internalName}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor="n-period" className={labelClass}>Month</label>
          <input id="n-period" name="period" type="month" defaultValue={period} className={inputClass} />
        </div>
        <div className="sm:col-span-3"><button type="submit" className={primaryButtonClass}>Check this site and month</button></div>
      </form>

      {preview && calc ? (
        <section aria-labelledby="preview-heading" className={panelClass} data-testid="settlement-preview">
          <h2 id="preview-heading" className="mb-3 text-xl font-bold">Check for {preview.site.internalName}, {period}</h2>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div><dt className="text-sm font-semibold">Gross attributable media receipts</dt><dd data-testid="preview-gross">{formatGhs(calc.grossAttributablePesewas)}</dd></div>
            <div><dt className="text-sm font-semibold">Refunds and credits</dt><dd>{formatGhs(calc.deductionsPesewas)}</dd></div>
            <div><dt className="text-sm font-semibold">Share base</dt><dd>{formatGhs(calc.shareBasePesewas)}</dd></div>
            <div><dt className="text-sm font-semibold">Host share</dt><dd>{calc.shareBps === null ? "Not set: no usable agreement" : `${(calc.shareBps / 100).toFixed(2)}% (${calc.shareBps} basis points)`}</dd></div>
            <div><dt className="text-sm font-semibold">Amount due to host</dt><dd>{calc.sharePesewas === null ? "Not calculated" : formatGhs(calc.sharePesewas)}</dd></div>
          </dl>
          {calc.blockers.length > 0 ? (
            <div className="mt-4" data-testid="preview-blockers">
              <h3 className="font-bold">Blockers</h3>
              <ul className="list-disc space-y-1 pl-5">
                {calc.blockers.map((b, i) => <li key={`${b.code}-${i}`}><span className="font-semibold">{BLOCKER_WORDS[b.code] ?? b.code}</span>: {b.message}</li>)}
              </ul>
              {calc.blockers.some((b) => b.code.startsWith("AGREEMENT_")) ? (
                <p className="mt-2"><Link href={`/admin/settlements/agreements/${preview.site.id}`} className={linkClass}>Record the host agreement for this site</Link></p>
              ) : null}
            </div>
          ) : null}
          {calc.warnings.length > 0 ? (
            <ul className="mt-4 list-disc space-y-1 pl-5" data-testid="preview-warnings">
              {calc.warnings.map((w, i) => <li key={i}>{w.message}</li>)}
            </ul>
          ) : null}
          {existing.length > 0 ? (
            <div className="mt-4" data-testid="preview-existing">
              <p className="font-semibold">A statement already exists for this month. Open it instead of creating another.</p>
              <ul className="list-disc pl-5">
                {existing.map((e) => <li key={e.id}><Link href={`/admin/settlements/${e.id}`} className={linkClass}>Revision {e.revision}, {STATUS_WORDS[e.status] ?? e.status}</Link></li>)}
              </ul>
            </div>
          ) : calc.status === "OK" ? (
            <form action={createSettlementAction} className="mt-4" aria-label="Create draft statement">
              <input type="hidden" name="siteId" value={preview.site.id} />
              <input type="hidden" name="period" value={period} />
              <input type="hidden" name="idempotencyKey" value={randomUUID()} />
              <button type="submit" className={primaryButtonClass}>Create draft statement</button>
            </form>
          ) : (
            <p className="mt-4 font-semibold" data-testid="preview-blocked">A draft cannot be created while this is blocked.</p>
          )}
        </section>
      ) : (
        <p data-testid="preview-prompt">Choose a site to see what a statement would contain.</p>
      )}
    </div>
  );
}
