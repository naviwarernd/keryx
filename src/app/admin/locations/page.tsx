import type { Metadata } from "next";
import Link from "next/link";
import { requirePageStaff } from "@/app/admin/staff";
import { linkClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { listSites } from "@/modules/catalog/service";

export const metadata: Metadata = { title: "Locations", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const STATES: Record<string, string> = { DRAFT: "Draft", READY: "Published", PAUSED: "Paused", ARCHIVED: "Archived" };

function Badge({ state }: { state: string }) {
  return <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold">{STATES[state] ?? state}</span>;
}

export default async function LocationsAdmin() {
  const staff = await requirePageStaff();
  const sites = await listSites(getDb(), staff);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold sm:text-4xl">Locations</h1>
        <Link href="/admin/locations/new" className={primaryButtonClass}>New site</Link>
      </div>
      <p className="max-w-3xl">
        Sites and their placements. Nothing is public until a placement passes the readiness checks and you publish it.
      </p>
      {sites.length === 0 ? (
        <div className={panelClass} data-testid="admin-locations-empty">
          <p>No sites yet. Add a site when you have a real location to record.</p>
        </div>
      ) : (
        <ul className="space-y-4">
          {sites.map((s) => (
            <li key={s.id} className={panelClass}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xl font-bold">
                  <Link href={`/admin/locations/${s.id}`} className={linkClass}>{s.internalName}</Link>
                </h2>
                <Badge state={s.state} />
              </div>
              <p className="mt-1 text-sm">{s.area}, {s.city}</p>
              {s.placements.length === 0 ? (
                <p className="mt-3 text-sm">No placements yet.</p>
              ) : (
                <ul className="mt-3 space-y-1">
                  {s.placements.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold">{p.publicTitle}</span>
                      <span>{p.format === "WALL" ? "Wall" : "Screen"}</span>
                      <Badge state={p.state} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
