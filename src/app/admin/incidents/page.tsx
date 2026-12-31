import type { Metadata } from "next";
import Link from "next/link";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { BOOKING_ERRORS, BOOKING_NOTICES } from "@/components/admin/booking-text";
import { formatDateTime } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listIncidents } from "@/modules/bookings/incidents";
import { resolveIncidentAction } from "../bookings/actions";

export const metadata: Metadata = { title: "Incidents", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function IncidentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const state = first(query.state);
  const code = first(query.error);
  const notice = BOOKING_NOTICES[first(query.notice) ?? ""];
  let incidents: Awaited<ReturnType<typeof listIncidents>> = [];
  let filterError = false;
  try {
    incidents = await listIncidents(getDb(), staff, null, state ? { state } : {});
  } catch (error) {
    if (error instanceof AdminError && error.code === "VALIDATION_ERROR") filterError = true;
    else throw error;
  }

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Incidents</h1>
      <p className="max-w-2xl">
        An open incident blocks new holds, scheduling and activation on its placement and marks live bookings there as blocked. Open an incident from the booking page. Resolve it here or there.
      </p>
      {notice ? <p role="status" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{BOOKING_ERRORS[code] ?? "Something went wrong. Try again."}</p> : null}
      {filterError ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">That filter is not valid.</p> : null}

      <form method="get" action="/admin/incidents" className={`${panelClass} grid gap-4 sm:grid-cols-3`} aria-label="Filter incidents">
        <div>
          <label htmlFor="f-state" className={labelClass}>State</label>
          <select id="f-state" name="state" defaultValue={state ?? ""} className={inputClass}>
            <option value="">Any state</option>
            <option value="OPEN">Open</option>
            <option value="RESOLVED">Resolved</option>
          </select>
        </div>
        <div className="flex items-end"><button type="submit" className={secondaryButtonClass}>Apply filter</button></div>
      </form>

      <section aria-labelledby="list-heading" className={panelClass}>
        <h2 id="list-heading" className="mb-3 text-xl font-bold">All incidents</h2>
        {incidents.length === 0 ? (
          <p data-testid="incidents-empty">No incidents match.</p>
        ) : (
          <ul className="divide-y divide-midnight/15" data-testid="incident-list">
            {incidents.map((inc, i) => (
              <li key={inc.id} className="space-y-2 py-3">
                <p className="break-words font-semibold">
                  {inc.state === "OPEN" ? "Open" : "Resolved"} · opened {formatDateTime(inc.openedAt)} ·{" "}
                  <Link href={`/admin/inventory/${inc.placementId}`} className={linkClass}>placement {inc.placementId.slice(0, 8)}</Link>
                </p>
                <p className="break-words text-sm">Cause: {inc.cause}{inc.response ? ` · Response: ${inc.response}` : ""}{inc.makegoodDecision ? ` · Make-good: ${inc.makegoodDecision.toLowerCase()}` : ""}</p>
                {inc.state === "OPEN" ? (
                  <form action={resolveIncidentAction} className="grid max-w-3xl gap-4 sm:grid-cols-2" aria-label={`Resolve incident ${i + 1}`}>
                    <input type="hidden" name="incidentId" value={inc.id} />
                    <input type="hidden" name="expectedVersion" value={inc.version} />
                    <div className="min-w-0">
                      <label htmlFor={`i-${i}-resp`} className={labelClass}>Response taken</label>
                      <input id={`i-${i}-resp`} name="response" maxLength={1000} className={inputClass} />
                    </div>
                    <div className="min-w-0">
                      <label htmlFor={`i-${i}-mg`} className={labelClass}>Make-good decision</label>
                      <select id={`i-${i}-mg`} name="makegoodDecision" className={inputClass} defaultValue="NONE">
                        <option value="NONE">None</option>
                        <option value="MAKEGOOD">Make-good</option>
                        <option value="CREDIT">Credit</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2"><button type="submit" className={secondaryButtonClass}>Resolve incident</button></div>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
