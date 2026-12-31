import type { Metadata } from "next";
import Link from "next/link";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { fieldList, QUOTE_ERRORS } from "@/components/admin/quote-text";
import { QuoteLinesFields } from "@/components/admin/QuoteLinesFields";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { listInventory } from "@/modules/inventory/service";
import { listOrganizations } from "@/modules/organizations/service";
import { createQuoteAction } from "../actions";

export const metadata: Metadata = { title: "New quote", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function NewQuotePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const db = getDb();
  const [orgs, overview] = await Promise.all([listOrganizations(db, staff), listInventory(db, staff)]);
  const organizations = orgs.filter((o) => o.lifecycle === "ACTIVE");
  const placements = overview.map((p) => ({ id: p.placementId, title: p.title, format: p.format, siteTitle: p.siteTitle }));
  const code = first(query.error);
  const fields = fieldList(query.fields);

  return (
    <div className="space-y-6">
      <p><Link href="/admin/quotes" className={linkClass}>Back to quotes</Link></p>
      <h1 className="text-3xl font-bold sm:text-4xl">New quote</h1>
      <p className="max-w-2xl">
        Enter every price yourself, in whole pesewas. Keryx does not suggest rates and does not calculate tax: the tax amount and its label are what you type. A line with no placement, or a placement that is not yet eligible, makes the quote conditional.
      </p>
      {code ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {QUOTE_ERRORS[code] ?? "Something went wrong. Try again."}
          {fields.length ? ` Check: ${fields.join("; ")}.` : ""}
        </p>
      ) : null}
      {organizations.length === 0 ? (
        <section className={panelClass} data-testid="no-organizations">
          <p>No active organizations yet. <Link href="/admin/organizations" className={linkClass}>Create an organization</Link> first.</p>
        </section>
      ) : (
        <form action={createQuoteAction} className="space-y-6" aria-label="Create quote">
          <section aria-labelledby="terms-heading" className={`${panelClass} grid gap-4 sm:grid-cols-2`}>
            <h2 id="terms-heading" className="text-xl font-bold sm:col-span-2">Quote terms</h2>
            <div className="min-w-0">
              <label htmlFor="q-org" className={labelClass}>Organization</label>
              <select id="q-org" name="organizationId" required className={inputClass} defaultValue="">
                <option value="" disabled>Choose an organization</option>
                {organizations.map((o) => <option key={o.id} value={o.id}>{o.displayName}</option>)}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="q-lead" className={labelClass}>Lead id (optional)</label>
              <input id="q-lead" name="leadId" autoComplete="off" className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="q-valid" className={labelClass}>Valid until (Accra time, optional for a draft)</label>
              <input id="q-valid" name="validUntil" type="datetime-local" className={inputClass} />
            </div>
            <div className="min-w-0">
              <label htmlFor="q-hours" className={labelClass}>Hold duration in hours (empty uses the 48 hour proposal)</label>
              <input id="q-hours" name="holdDurationHours" inputMode="numeric" className={inputClass} />
            </div>
          </section>
          <section aria-labelledby="lines-heading" className={panelClass}>
            <h2 id="lines-heading" className="mb-3 text-xl font-bold">Lines</h2>
            <p className="mb-4 max-w-2xl">Fill in the rows you need. Empty rows are ignored. Each line prices out as media + production - discount + tax.</p>
            <QuoteLinesFields placements={placements} rows={3} />
          </section>
          <button type="submit" className={primaryButtonClass}>Create draft quote</button>
        </form>
      )}
    </div>
  );
}
