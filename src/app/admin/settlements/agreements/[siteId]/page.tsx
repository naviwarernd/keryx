import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { SETTLEMENT_ERRORS, SETTLEMENT_FIELD_WORDS, SETTLEMENT_NOTICES } from "@/components/admin/settlement-text";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { getSite } from "@/modules/catalog/service";
import { listAgreements } from "@/modules/settlements/service";
import { createAgreementAction } from "../../actions";

export const metadata: Metadata = { title: "Host agreements", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AgreementsPage({ params, searchParams }: { params: Promise<{ siteId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const { siteId } = await params;
  const query = await searchParams;
  const db = getDb();
  let site: Awaited<ReturnType<typeof getSite>>;
  let agreements: Awaited<ReturnType<typeof listAgreements>>;
  try {
    site = await getSite(db, staff, siteId);
    agreements = await listAgreements(db, staff, siteId);
  } catch (error) {
    if (error instanceof AdminError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) notFound();
    throw error;
  }
  const notice = SETTLEMENT_NOTICES[first(query.snotice) ?? ""];
  const code = first(query.serror);
  const fields = (first(query.sfields) ?? "").split(",").filter((f) => SETTLEMENT_FIELD_WORDS[f]).map((f) => SETTLEMENT_FIELD_WORDS[f]);

  return (
    <div className="space-y-6">
      <p><Link href="/admin/settlements" className={linkClass}>Back to settlements</Link></p>
      <div>
        <h1 className="break-words text-3xl font-bold sm:text-4xl">Host agreements</h1>
        <p className="mt-1 break-words" data-testid="agreement-site">{site.site.internalName}</p>
      </div>
      <p className="max-w-2xl">
        Enter the host share exactly as written in the signed agreement. There is no default. Each save is a new immutable version. A statement uses the newest version that covers its whole month.
      </p>
      {notice ? <p role="status" data-testid="agreement-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? (
        <p role="alert" data-testid="agreement-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {SETTLEMENT_ERRORS[code] ?? "Something went wrong. Try again."}
          {fields.length ? ` Check: ${fields.join("; ")}.` : ""}
        </p>
      ) : null}

      <section aria-labelledby="versions-heading" className={panelClass}>
        <h2 id="versions-heading" className="mb-3 text-xl font-bold">Recorded versions</h2>
        {agreements.length === 0 ? (
          <p data-testid="agreements-empty">No agreement is recorded for this site. Statements are blocked until one is.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-left text-sm" data-testid="agreement-table">
              <caption className="sr-only">Host agreement versions, newest first</caption>
              <thead>
                <tr>{["Version", "Share (basis points)", "Effective from", "Effective to (exclusive)", "Reference", "Signed on", "Signed confirmed", "Allocation method"].map((h) => <th key={h} scope="col" className="border-b-2 border-midnight/30 py-2 pr-3">{h}</th>)}</tr>
              </thead>
              <tbody>
                {agreements.map((a) => (
                  <tr key={a.id} data-testid="agreement-row">
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{a.version}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{a.shareBps}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{a.effectiveFrom}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{a.effectiveTo ?? "Open ended"}</td>
                    <td className="break-words border-b border-midnight/15 py-2 pr-3 align-top">{a.agreementReference}</td>
                    <td className="break-words border-b border-midnight/15 py-2 pr-3 align-top">{a.signedOn}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{a.signedConfirmed ? "Yes" : "No"}</td>
                    <td className="break-words border-b border-midnight/15 py-2 pr-3 align-top">{a.allocationMethod}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="new-agreement-heading" className={panelClass}>
        <h2 id="new-agreement-heading" className="mb-3 text-xl font-bold">Record a new version</h2>
        <form action={createAgreementAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label="Record host agreement">
          <input type="hidden" name="siteId" value={site.site.id} />
          <div className="min-w-0">
            <label htmlFor="a-share" className={labelClass}>Host share in basis points (2000 is 20%)</label>
            <input id="a-share" name="shareBps" inputMode="numeric" autoComplete="off" className={inputClass} />
          </div>
          <div className="min-w-0">
            <label htmlFor="a-ref" className={labelClass}>Agreement reference</label>
            <input id="a-ref" name="agreementReference" maxLength={200} className={inputClass} />
          </div>
          <div className="min-w-0">
            <label htmlFor="a-from" className={labelClass}>Effective from</label>
            <input id="a-from" name="effectiveFrom" type="date" className={inputClass} />
          </div>
          <div className="min-w-0">
            <label htmlFor="a-to" className={labelClass}>Effective to, exclusive (optional)</label>
            <input id="a-to" name="effectiveTo" type="date" className={inputClass} />
          </div>
          <div className="min-w-0">
            <label htmlFor="a-signed" className={labelClass}>Signed on (free text)</label>
            <input id="a-signed" name="signedOn" maxLength={80} className={inputClass} />
          </div>
          <div className="min-w-0">
            <label htmlFor="a-method" className={labelClass}>Allocation method</label>
            <input id="a-method" name="allocationMethod" maxLength={500} className={inputClass} />
          </div>
          <div className="flex items-start gap-2 sm:col-span-2">
            <input id="a-confirm" name="signedConfirmed" type="checkbox" className="mt-1 h-5 w-5" />
            <label htmlFor="a-confirm" className="font-semibold">I confirm this agreement is signed. Leave this unchecked to record it as unsigned, which blocks approval.</label>
          </div>
          <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass}>Record agreement version</button></div>
        </form>
      </section>
    </div>
  );
}
