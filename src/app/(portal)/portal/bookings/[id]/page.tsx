import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { CreativeUpload } from "@/components/portal/CreativeUpload";
import { RenewalForm } from "@/components/portal/RenewalForm";
import { formatDay, formatMoment, ghs, PortalDenied, PortalSignIn, StatusChip } from "@/components/portal/text";
import { reportRows } from "@/modules/delivery/render";
import { getDb } from "@/db/client";
import { isPilotPortalEnabled } from "@/lib/env";
import { AdminError } from "@/modules/admin/errors";
import { resolvePortalBookingAccess } from "@/modules/portal/page-access";
import { getPortalBooking } from "@/modules/portal/service";
import type { PortalBookingDetail, PortalCreativeStatus } from "@/modules/portal/types";

export const metadata: Metadata = { title: "Campaign | Advertiser portal", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "creative", label: "Creative" },
  { key: "delivery", label: "Delivery" },
  { key: "invoice", label: "Invoice" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const CREATIVE_WORDS: Record<PortalCreativeStatus, string> = {
  CHECKING: "Being checked",
  IN_REVIEW: "In review",
  APPROVED: "Approved",
  REJECTED: "Not approved",
  SUPERSEDED: "Replaced by a newer version",
};

const linkClass = "font-semibold underline underline-offset-2 hover:text-teal";
const panelClass = "rounded-lg border border-midnight/15 bg-white p-4 sm:p-6";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function PortalBookingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isPilotPortalEnabled()) notFound();
  const { id } = await params;
  const query = await searchParams;
  const requested = first(query.tab);
  const tab: Tab = TABS.find((t) => t.key === requested)?.key ?? "overview";

  const access = await resolvePortalBookingAccess(id);
  if (access.kind === "signin") return <PortalSignIn callbackURL={`/portal/bookings/${id.slice(0, 40)}`} />;
  if (access.kind === "denied") return <PortalDenied />;
  if (access.kind !== "ok") notFound();

  let detail: PortalBookingDetail;
  try {
    detail = await getPortalBooking(getDb(), { userId: access.member.userId, organizationId: access.member.organizationId }, id);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const org = access.organizations.length > 1 ? `organization=${access.member.organizationId}` : "";
  const href = (t?: Tab) => `/portal/bookings/${id}${[t && t !== "overview" ? `tab=${t}` : "", org].filter(Boolean).length ? `?${[t && t !== "overview" ? `tab=${t}` : "", org].filter(Boolean).join("&")}` : ""}`;

  return (
    <div className="max-w-3xl space-y-6">
      <p>
        <Link href={`/portal${org ? `?${org}` : ""}`} className={linkClass}>Back to your campaigns</Link>
      </p>
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider">Campaign</p>
        <h1 className="break-words text-3xl font-bold sm:text-4xl" data-testid="campaign-heading">{detail.reference}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <StatusChip label={detail.statusLabel} />
          <span>{formatDay(detail.startDate)} to {formatDay(detail.endDate)}</span>
        </p>
      </div>

      <section aria-labelledby="blockers-heading" className={panelClass} data-testid="blockers">
        <h2 id="blockers-heading" className="mb-2 text-xl font-bold">What is needed</h2>
        {detail.blockers.length === 0 ? (
          <p data-testid="no-blockers">Nothing is holding up this campaign.</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5">
            {detail.blockers.map((b) => (
              <li key={b.code} data-testid="blocker">{b.message}</li>
            ))}
          </ul>
        )}
      </section>

      <nav aria-label="Campaign sections">
        <ul className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <li key={t.key}>
              <Link
                href={href(t.key)}
                aria-current={t.key === tab ? "page" : undefined}
                className={`touch-target inline-flex items-center rounded-md border-2 border-midnight px-4 py-2 font-semibold ${t.key === tab ? "bg-midnight text-cream" : "hover:bg-midnight hover:text-cream"}`}
              >
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {tab === "overview" ? <Overview detail={detail} /> : null}
      {tab === "creative" ? <Creative detail={detail} id={id} /> : null}
      {tab === "delivery" ? <Delivery detail={detail} id={id} /> : null}
      {tab === "invoice" ? <Invoice detail={detail} /> : null}

      <SignOutButton redirectTo="/portal" />
    </div>
  );
}

function Delivery({ detail, id }: { detail: PortalBookingDetail; id: string }) {
  const { reports } = detail.delivery;
  return (
    <section aria-labelledby="delivery-heading" className={panelClass}>
      <h2 id="delivery-heading" className="mb-2 text-xl font-bold">Delivery</h2>
      {reports.length === 0 ? (
        <p data-testid="delivery-empty">{detail.delivery.message}</p>
      ) : (
        <div className="space-y-6">
          <p className="max-w-2xl text-sm">Plays are completed events recorded by the screen player. These reports do not measure viewers, impressions, reach or sales. Figures marked unavailable are unknown, not zero.</p>
          <ul className="space-y-6">
            {reports.map((r) => (
              <li key={r.id} data-testid="delivery-report" className="rounded-md border border-midnight/20 p-4">
                <h3 className="text-lg font-bold">
                  {formatDay(r.periodStart)} to {formatDay(r.periodEnd)} <span className="text-sm font-semibold">(end date not included)</span>
                </h3>
                <p className="mt-1 text-sm" data-testid="delivery-report-meta">
                  Revision {r.revision}{r.current ? " (current)" : " (replaced by a newer revision)"} · published {formatMoment(r.publishedAt)}
                </p>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-[32rem] border-collapse text-left text-sm">
                    <caption className="sr-only">Figures for revision {r.revision}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className="border-b-2 border-midnight/30 py-2 pr-3">Figure</th>
                        <th scope="col" className="border-b-2 border-midnight/30 py-2 pr-3">Value</th>
                        <th scope="col" className="border-b-2 border-midnight/30 py-2 pr-3">Status</th>
                        <th scope="col" className="border-b-2 border-midnight/30 py-2">Basis</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reportRows(r).map((row) => (
                        <tr key={`${row.section}-${row.label}`} data-testid="delivery-figure">
                          <th scope="row" className="border-b border-midnight/15 py-2 pr-3 align-top font-semibold">{row.label}</th>
                          <td className="border-b border-midnight/15 py-2 pr-3 align-top">{row.value}</td>
                          <td className="border-b border-midnight/15 py-2 pr-3 align-top">{row.status}</td>
                          <td className="border-b border-midnight/15 py-2 align-top break-words">{row.basis}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-3 flex flex-wrap gap-4">
                  <a className={linkClass} href={`/api/v1/portal/bookings/${id}/reports/${r.id}/download?format=html`}>Download printable summary (HTML)</a>
                  <a className={linkClass} href={`/api/v1/portal/bookings/${id}/reports/${r.id}/download?format=csv`}>Download CSV</a>
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Overview({ detail }: { detail: PortalBookingDetail }) {
  return (
    <div className="space-y-6">
      <section aria-labelledby="placements-heading" className={panelClass}>
        <h2 id="placements-heading" className="mb-3 text-xl font-bold">Placements</h2>
        <ul className="space-y-4">
          {detail.placements.map((p, i) => (
            <li key={`${p.title}-${i}`} data-testid="placement">
              <p className="break-words font-semibold">{p.title}</p>
              <p className="text-sm">{p.area} · {p.format === "WALL" ? "Wall" : "Screen"} · {formatDay(p.startDate)} to {formatDay(p.endDate)} · Quantity {p.quantity}</p>
              {p.widthMm && p.heightMm ? <p className="text-sm">Size: {p.widthMm} x {p.heightMm} mm</p> : null}
              {p.resolutionWidthPx && p.resolutionHeightPx ? <p className="text-sm">Screen resolution: {p.resolutionWidthPx} x {p.resolutionHeightPx} px{p.orientation ? `, ${p.orientation.toLowerCase()}` : ""}</p> : null}
              {p.creativeSpec ? <p className="text-sm break-words">Creative specification: {p.creativeSpec}</p> : null}
            </li>
          ))}
        </ul>
        {detail.schedule ? <p className="mt-3 text-sm" data-testid="schedule">Operating window: {detail.schedule.operatingWindow}</p> : <p className="mt-3 text-sm">Exact schedule: not recorded yet.</p>}
      </section>
      <section aria-labelledby="agreed-heading" className={panelClass}>
        <h2 id="agreed-heading" className="mb-2 text-xl font-bold">Agreed quote</h2>
        <p className="text-sm">Quote {detail.quoteReference}</p>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
          <dt>Subtotal</dt><dd className="text-right">{ghs(detail.agreedTotal.subtotalPesewas, detail.agreedTotal.currency)}</dd>
          <dt>Tax</dt><dd className="text-right">{ghs(detail.agreedTotal.taxPesewas, detail.agreedTotal.currency)}</dd>
          <dt className="font-bold">Total</dt><dd className="text-right font-bold" data-testid="agreed-total">{ghs(detail.agreedTotal.totalPesewas, detail.agreedTotal.currency)}</dd>
        </dl>
      </section>
      <section aria-labelledby="timeline-heading" className={panelClass}>
        <h2 id="timeline-heading" className="mb-2 text-xl font-bold">Timeline</h2>
        <ol className="space-y-2" data-testid="timeline">
          {detail.timeline.map((t) => (
            <li key={t.key} data-testid="timeline-entry">
              <span className="font-semibold">{t.label}</span> <span className="text-sm">{formatMoment(t.at)}</span>
            </li>
          ))}
        </ol>
      </section>
      {detail.can.renew ? (
        <section aria-labelledby="renew-heading" className={panelClass}>
          <h2 id="renew-heading" className="mb-2 text-xl font-bold">Renew this campaign</h2>
          <p className="mb-3">Tell us what you would like to run next. Keryx will follow up with a new quote. Nothing is booked or held by sending this.</p>
          <RenewalForm bookingId={detail.id} />
        </section>
      ) : detail.status === "LIVE" || detail.status === "COMPLETED" ? (
        <p data-testid="renewal-readonly" className="text-sm">Only an organization admin can request a renewal.</p>
      ) : null}
    </div>
  );
}

function Creative({ detail, id }: { detail: PortalBookingDetail; id: string }) {
  return (
    <div className="space-y-6">
      <section aria-labelledby="versions-heading" className={panelClass}>
        <h2 id="versions-heading" className="mb-3 text-xl font-bold">Creative versions</h2>
        {detail.creative.versions.length === 0 ? (
          <p data-testid="no-creative">No creative has been uploaded yet.</p>
        ) : (
          <ul className="space-y-4" data-testid="creative-versions">
            {detail.creative.versions.map((v) => (
              <li key={v.id} data-testid="creative-version">
                <p className="font-semibold">Version {v.versionNo}: <span data-testid="creative-status">{CREATIVE_WORDS[v.status]}</span></p>
                <p className="text-sm">Uploaded {formatMoment(v.uploadedAt)} · {v.mime}{v.widthPx && v.heightPx ? ` · ${v.widthPx} x ${v.heightPx} px` : ""}</p>
                {v.status === "REJECTED" && v.rejectionReason ? <p className="mt-1 break-words" data-testid="rejection-reason">Reason: {v.rejectionReason}</p> : null}
                {v.assetId ? (
                  <p className="mt-1 text-sm">
                    <a className={linkClass} href={`/api/v1/portal/assets/${v.assetId}`}>Download version {v.versionNo}</a>
                  </p>
                ) : null}
                {v.assetId && v.status === "APPROVED" ? (
                  // The preview is streamed by the secure same-origin route: no shared link, no public URL.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/v1/portal/assets/${v.assetId}?inline=1`} alt={`Approved creative, version ${v.versionNo}`} className="mt-2 max-h-48 max-w-full rounded border border-midnight/15" />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="upload-heading" className={panelClass}>
        <h2 id="upload-heading" className="mb-3 text-xl font-bold">Upload a creative</h2>
        {detail.can.upload ? (
          <CreativeUpload bookingId={id} uploadsOpen={detail.creative.uploadsOpen} />
        ) : (
          <p data-testid="upload-readonly">Only an organization admin can upload creatives. You can see every version and its status here.</p>
        )}
      </section>
    </div>
  );
}

function Invoice({ detail }: { detail: PortalBookingDetail }) {
  const inv = detail.invoice;
  return (
    <section aria-labelledby="invoice-heading" className={panelClass}>
      <h2 id="invoice-heading" className="mb-2 text-xl font-bold">Invoice</h2>
      {!inv ? (
        <p data-testid="invoice-empty">Your invoice has not been issued yet.</p>
      ) : (
        <>
          <p className="text-sm">Invoice {inv.reference} · issued {formatMoment(inv.issuedAt)}</p>
          <p className="mt-2">Payment status: <strong data-testid="payment-label">{inv.paymentLabel}</strong></p>
          <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            <dt>Subtotal</dt><dd className="text-right">{ghs(inv.subtotalPesewas, inv.currency)}</dd>
            <dt>Tax</dt><dd className="text-right">{ghs(inv.taxPesewas, inv.currency)}</dd>
            <dt className="font-bold">Total</dt><dd className="text-right font-bold">{ghs(inv.totalPesewas, inv.currency)}</dd>
            <dt>Paid (verified payments)</dt><dd className="text-right" data-testid="paid-amount">{ghs(inv.paidPesewas, inv.currency)}</dd>
            <dt>Outstanding</dt><dd className="text-right">{ghs(inv.outstandingPesewas, inv.currency)}</dd>
          </dl>
        </>
      )}
      <p className="mt-4 text-sm">Payments are confirmed by Keryx after they are received. There is no online payment here. Questions? <Link href="/contact" className={linkClass}>Contact Keryx</Link>.</p>
    </section>
  );
}
