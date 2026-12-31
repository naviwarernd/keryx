import type { Metadata } from "next";
import Link from "next/link";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { CREATIVE_ERRORS, CREATIVE_NOTICES, CREATIVE_STATUS_WORDS, SCAN_WORDS } from "@/components/admin/creative-text";
import { formatDateTime } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { getCreativeStorageMode } from "@/lib/env";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listCreatives } from "@/modules/creatives/service";
import { approveCreativeAction, overrideScanAction, purgeAction, rejectCreativeAction } from "./actions";

export const metadata: Metadata = { title: "Creatives", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const STATUSES = ["UPLOADED", "QUARANTINED", "IN_REVIEW", "APPROVED", "REJECTED", "SUPERSEDED"] as const;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function CreativesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const status = first(query.status);
  const code = first(query.error);
  const mode = getCreativeStorageMode();
  let rows: Awaited<ReturnType<typeof listCreatives>> = [];
  let filterError = false;
  try {
    rows = await listCreatives(getDb(), staff, { ...(status ? { status } : {}) });
  } catch (error) {
    if (error instanceof AdminError && error.code === "VALIDATION_ERROR") filterError = true;
    else throw error;
  }
  const notice = CREATIVE_NOTICES[first(query.notice) ?? ""];
  const count = (key: string) => (/^\d{1,6}$/.test(first(query[key]) ?? "") ? first(query[key]) : "0");
  const purged = first(query.notice) === "purged";

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Creatives</h1>
      <p className="max-w-2xl">
        Advertiser files wait here after upload. A file is shown only after it has passed type, size and dimension checks and a malware scan, or after you release it with a reason.
        Approving needs the advertiser&apos;s rights acknowledgement and a regulated-sector clearance reference. Nothing here is sample data.
      </p>
      {mode === "off" ? (
        <p role="status" data-testid="storage-off" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          Creative storage is switched off (CREATIVE_STORAGE_MODE=off). Advertisers cannot upload, and booking gates use the deprecated manual record.
        </p>
      ) : null}
      {notice ? (
        <p role="status" data-testid="creative-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">
          {purged ? `Purge finished: ${count("purged")} removed${first(query.more) === "1" ? ", more remain, run it again" : ""}.` : notice}
        </p>
      ) : null}
      {code ? <p role="alert" data-testid="creative-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{CREATIVE_ERRORS[code] ?? "Something went wrong. Try again."}</p> : null}
      {filterError ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">That filter is not valid.</p> : null}

      <form method="get" action="/admin/creatives" className={`${panelClass} grid gap-4 sm:grid-cols-2`} aria-label="Filter creatives">
        <div>
          <label htmlFor="f-status" className={labelClass}>Status</label>
          <select id="f-status" name="status" defaultValue={status ?? ""} className={inputClass}>
            <option value="">Any status (in review first)</option>
            {STATUSES.map((s) => <option key={s} value={s}>{CREATIVE_STATUS_WORDS[s]}</option>)}
          </select>
        </div>
        <div className="flex items-end"><button type="submit" className={secondaryButtonClass}>Apply filter</button></div>
      </form>

      <section aria-labelledby="queue-heading" className={panelClass}>
        <h2 id="queue-heading" className="mb-3 text-xl font-bold">Review queue</h2>
        {rows.length === 0 ? (
          <p data-testid="creatives-empty">No creatives match. Uploads from advertisers appear here.</p>
        ) : (
          <ul className="divide-y divide-midnight/15" data-testid="creative-list">
            {rows.map((c) => (
              <li key={c.id} className="space-y-3 py-4" data-testid={`creative-${c.id}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={`/admin/bookings/${c.bookingId}`} className={`${linkClass} break-all`}>{c.bookingReference}</Link>
                  <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold" data-testid="creative-status">{CREATIVE_STATUS_WORDS[c.status] ?? c.status}</span>
                </div>
                <p className="break-words text-sm">
                  Version {c.versionNo} · {c.mime} · {c.widthPx} x {c.heightPx} px · uploaded {formatDateTime(c.createdAt)}
                </p>
                <p className="break-words text-sm" data-testid="creative-scan">
                  {SCAN_WORDS[c.scanStatus] ?? c.scanStatus}
                  {c.scanOverridden ? " · released by an admin override (reason recorded)" : ""} · rights {c.rightsAckAt ? "acknowledged" : "not acknowledged"}
                </p>
                <p className="break-all text-xs">sha256 {c.sha256}</p>
                {c.rejectionReason ? <p className="break-words text-sm">Rejected: {c.rejectionReason}</p> : null}
                {c.assetStatus === "VERIFIED" ? (
                  // Staff-only stream of a VERIFIED, inspected JPEG or PNG. The route sets nosniff, no-store and a sandboxing CSP.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/v1/admin/creatives/${c.id}/download?inline=1`} alt={`Uploaded creative, version ${c.versionNo}`} className="max-h-64 max-w-full rounded border border-midnight/30 bg-white" />
                ) : (
                  <p className="text-sm" data-testid="no-preview">No preview: the file is not verified yet.</p>
                )}

                {c.status === "QUARANTINED" && c.scanStatus !== "INFECTED" ? (
                  <form action={overrideScanAction} className="max-w-xl space-y-2" aria-label={`Release ${c.bookingReference} version ${c.versionNo} without a scan`}>
                    <input type="hidden" name="versionId" value={c.id} />
                    <input type="hidden" name="expectedVersion" value={c.version} />
                    <label htmlFor={`o-${c.id}`} className={labelClass}>Reason for releasing without a clean scan (required)</label>
                    <input id={`o-${c.id}`} name="reason" maxLength={500} className={inputClass} />
                    <button type="submit" className={secondaryButtonClass}>Release from quarantine</button>
                  </form>
                ) : null}

                {c.status === "IN_REVIEW" ? (
                  <div className="grid gap-4 lg:grid-cols-2">
                    <form action={approveCreativeAction} className="space-y-2" aria-label={`Approve ${c.bookingReference} version ${c.versionNo}`}>
                      <input type="hidden" name="versionId" value={c.id} />
                      <input type="hidden" name="expectedVersion" value={c.version} />
                      <label htmlFor={`a-${c.id}`} className={labelClass}>Clearance reference (NOT_APPLICABLE if none)</label>
                      <input id={`a-${c.id}`} name="regulatoryClearanceRef" maxLength={200} className={inputClass} />
                      <button type="submit" className={primaryButtonClass}>Approve</button>
                    </form>
                    <form action={rejectCreativeAction} className="space-y-2" aria-label={`Reject ${c.bookingReference} version ${c.versionNo}`}>
                      <input type="hidden" name="versionId" value={c.id} />
                      <input type="hidden" name="expectedVersion" value={c.version} />
                      <label htmlFor={`r-${c.id}`} className={labelClass}>Reason for rejecting (required; the advertiser sees this text, so keep it factual and free of internal remarks)</label>
                      <input id={`r-${c.id}`} name="reason" maxLength={500} className={inputClass} />
                      <button type="submit" className={secondaryButtonClass}>Reject</button>
                    </form>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="purge-heading" className={panelClass}>
        <h2 id="purge-heading" className="mb-2 text-xl font-bold">Purge expired uploads</h2>
        <p className="mb-3 max-w-2xl">
          Hard-deletes failed or abandoned uploads that are past the retention period, in batches of at most 50. Files that have a creative version are never removed. The action is audited and reports counts only.
        </p>
        <form action={purgeAction} aria-label="Purge expired uploads">
          <button type="submit" className={secondaryButtonClass}>Purge expired uploads</button>
        </form>
      </section>
    </div>
  );
}
