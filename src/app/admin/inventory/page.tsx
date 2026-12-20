import type { Metadata } from "next";
import Link from "next/link";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDate } from "@/components/admin/format";
import { linkClass, panelClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { isPlacementEligibleForCommitments, listExpiringApprovals, listInventory } from "@/modules/inventory/service";

export const metadata: Metadata = { title: "Inventory", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const EXPIRY_WINDOW_DAYS = 30;

export default async function InventoryPage() {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const db = getDb();
  const [overview, expiring] = await Promise.all([listInventory(db, staff), listExpiringApprovals(db, staff, EXPIRY_WINDOW_DAYS)]);
  const rows = await Promise.all(overview.map(async (row) => ({ ...row, eligible: row.totalUnits > 0 ? true : await isPlacementEligibleForCommitments(db, row.placementId) })));
  const ready = rows.filter((r) => r.totalUnits > 0 || r.eligible);
  const notReady = rows.filter((r) => r.totalUnits === 0 && !r.eligible);

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Inventory</h1>
      <p className="max-w-2xl">
        Sellable capacity per placement. A wall has one unit. A screen has paid units and host reserved units. Counts and dates are the approved numbers you enter. Nothing here is sample data.
      </p>

      {expiring.length > 0 ? (
        <section aria-labelledby="expiring-heading" data-testid="expiring-notice" className="rounded-lg border-2 border-midnight bg-white p-4">
          <h2 id="expiring-heading" className="mb-2 text-xl font-bold">Approvals expiring within {EXPIRY_WINDOW_DAYS} days</h2>
          <p className="mb-2">When an approval expires, the placements it covers stop being eligible. Renew it before then.</p>
          <ul className="list-disc space-y-1 pl-5">
            {expiring.map((item) => (
              <li key={`${item.siteId}-${item.requirementType}`}>
                <Link href={`/admin/locations/${item.siteId}`} className={linkClass}>{item.siteTitle}</Link>
                {": "}{item.requirementType.replaceAll("_", " ").toLowerCase()} expires {formatDate(item.validUntil)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {rows.length === 0 ? (
        <section data-testid="inventory-empty" className={panelClass} aria-labelledby="empty-heading">
          <h2 id="empty-heading" className="mb-2 text-xl font-bold">No placements yet</h2>
          <p className="mb-3">Inventory starts from a published placement whose approvals are verified. Add a site and a placement first.</p>
          <Link href="/admin/locations" className={linkClass}>Go to locations</Link>
        </section>
      ) : (
        <>
          <section aria-labelledby="ready-heading" className={panelClass}>
            <h2 id="ready-heading" className="mb-3 text-xl font-bold">Placements with units or eligible for units</h2>
            {ready.length === 0 ? (
              <p data-testid="inventory-none-ready">No placement is eligible yet. Open one below to see what is missing.</p>
            ) : (
              <ul data-testid="inventory-ready" className="divide-y divide-midnight/15">
                {ready.map((r) => (
                  <li key={r.placementId} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                    <span className="min-w-0 break-words">
                      <Link href={`/admin/inventory/${r.placementId}`} className={linkClass}>{r.title}</Link>
                      <span className="block text-sm">{r.siteTitle} · {r.format === "WALL" ? "Wall" : "Screen"}</span>
                    </span>
                    <span className="text-sm">
                      {r.totalUnits === 0 ? "Eligible, no units yet" : `${r.paidUnits} paid, ${r.hostUnits} host`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {notReady.length > 0 ? (
            <section aria-labelledby="blocked-heading" className={panelClass}>
              <h2 id="blocked-heading" className="mb-3 text-xl font-bold">Not eligible yet</h2>
              <ul data-testid="inventory-not-ready" className="divide-y divide-midnight/15">
                {notReady.map((r) => (
                  <li key={r.placementId} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                    <span className="min-w-0 break-words">
                      <Link href={`/admin/inventory/${r.placementId}`} className={linkClass}>{r.title}</Link>
                      <span className="block text-sm">{r.siteTitle} · {r.format === "WALL" ? "Wall" : "Screen"}</span>
                    </span>
                    <span className="text-sm">See what is missing</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
