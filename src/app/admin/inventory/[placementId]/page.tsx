import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDate } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { INVENTORY_OPERATIONAL_STATES } from "@/db/schema/inventory";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { MAX_HOST_UNITS, MAX_PAID_UNITS } from "@/modules/inventory/types";
import { getCapacity, listExpiringApprovals } from "@/modules/inventory/service";
import { setCapacityAction, updateUnitAction } from "../actions";

export const metadata: Metadata = { title: "Inventory capacity", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  "capacity-saved": "Capacity saved.",
  "capacity-unchanged": "Nothing changed. The units already match what you entered.",
  "unit-saved": "Unit saved.",
};
const ERRORS: Record<string, string> = {
  VALIDATION_ERROR: "Review the highlighted fields and try again.",
  VERSION_CONFLICT: "This record changed since you opened it. The page now shows the latest state; check it and try again.",
  INVENTORY_BLOCKED: "This placement is not eligible for more inventory. The items that block it are listed below.",
  RESERVATION_CONFLICT: "An active reservation overlaps this change, so it was refused. Release or move the reservation first.",
  FORBIDDEN: "Your staff role cannot make this change.",
};
const FIELD_HINTS: Record<string, string> = {
  activeFrom: "Enter the first active day, or tick open ended.",
  activeLastDay: "Enter the last active day (on or after the first), or tick open ended.",
  paidCount: `Enter the approved number of paid units, 1 to ${MAX_PAID_UNITS}.`,
  hostCount: `Enter the number of host reserved units, 0 to ${MAX_HOST_UNITS}.`,
};
const STATE_WORDS: Record<string, string> = { ACTIVE: "Active", PAUSED: "Paused", RETIRED: "Retired" };

const dayText = (value: string | null, open: string) => (value ? formatDate(new Date(`${value}T00:00:00Z`)) : open);

export default async function InventoryCapacityPage({ params, searchParams }: { params: Promise<{ placementId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const { placementId } = await params;
  const query = await searchParams;
  const db = getDb();
  let capacity: Awaited<ReturnType<typeof getCapacity>>;
  try {
    capacity = await getCapacity(db, staff, placementId);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { placement, units, eligibility } = capacity;
  const expiring = (await listExpiringApprovals(db, staff, 30)).filter((a) => a.siteId === placement.siteId || a.placementIds.includes(placement.id));
  const notice = typeof query.notice === "string" ? NOTICES[query.notice] : undefined;
  const errorCode = typeof query.error === "string" ? query.error : undefined;
  const fieldErrors = typeof query.fields === "string" ? query.fields.split(",").filter((f) => f in FIELD_HINTS) : [];
  const isWall = placement.format === "WALL";
  const live = units.filter((u) => u.operationalState !== "RETIRED");
  const fieldError = (name: string) => (fieldErrors.includes(name) ? <p id={`err-${name}`} className="mt-1 text-sm font-semibold">{FIELD_HINTS[name]}</p> : null);
  const invalid = (name: string) => (fieldErrors.includes(name) ? { "aria-invalid": true, "aria-describedby": `err-${name}` } : {});

  return (
    <div className="space-y-6">
      <p><Link href="/admin/inventory" className={linkClass}>Back to inventory</Link></p>
      <div>
        <h1 className="break-words text-3xl font-bold sm:text-4xl">{placement.title}</h1>
        <p className="mt-1">{isWall ? "Wall" : "Screen"} · <Link href={`/admin/locations/${placement.siteId}`} className={linkClass}>Open the site</Link></p>
      </div>
      {notice ? <p role="status" data-testid="inventory-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {errorCode ? <p role="alert" data-testid="inventory-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{ERRORS[errorCode] ?? "Something went wrong. Try again."}</p> : null}

      {!eligibility.eligible ? (
        <section aria-labelledby="blocked-heading" data-testid="inventory-blocked" className="rounded-lg border-2 border-midnight bg-white p-4">
          <h2 id="blocked-heading" className="mb-2 text-xl font-bold">Not eligible for new inventory</h2>
          <p className="mb-2">Capacity can only grow while the placement is published and every approval is verified and in date. These items are missing:</p>
          <ul className="list-disc space-y-1 pl-5">
            {eligibility.missing.map((m) => (
              <li key={m.code}>{m.message} <span className="text-sm">({m.code})</span></li>
            ))}
          </ul>
          <p className="mt-3"><Link href={`/admin/locations/${placement.siteId}`} className={linkClass}>Fix these on the site page</Link></p>
        </section>
      ) : null}

      {expiring.length > 0 ? (
        <section aria-labelledby="expiring-heading" data-testid="expiring-notice" className="rounded-lg border-2 border-midnight bg-white p-4">
          <h2 id="expiring-heading" className="mb-2 text-xl font-bold">An approval expires soon</h2>
          <ul className="list-disc space-y-1 pl-5">
            {expiring.map((a) => (
              <li key={`${a.siteId}-${a.requirementType}`}>
                {a.requirementType.replaceAll("_", " ").toLowerCase()} expires {formatDate(a.validUntil)}. <Link href={`/admin/locations/${a.siteId}`} className={linkClass}>Renew it</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="units-heading" className={panelClass}>
        <h2 id="units-heading" className="mb-3 text-xl font-bold">Units</h2>
        {units.length === 0 ? (
          <p data-testid="units-empty">No units yet. Set the capacity below once the placement is eligible.</p>
        ) : (
          <ul data-testid="unit-list" className="divide-y divide-midnight/15">
            {units.map((u) => (
              <li key={u.id} data-testid={`unit-${u.unitKey}`} className="py-3">
                <p className="font-semibold">{u.unitKey}</p>
                <p className="text-sm">
                  {u.kind === "HOST" ? "Host reserved, never sellable" : u.sellable ? "Sellable" : "Not sellable"} · {STATE_WORDS[u.operationalState] ?? u.operationalState} · from {dayText(u.activeFrom, "open")} to {dayText(u.activeLastDay, "open")}
                </p>
                <form action={updateUnitAction} aria-label={`Update ${u.unitKey}`} className="mt-2 flex flex-wrap items-end gap-3">
                  <input type="hidden" name="placementId" value={placement.id} />
                  <input type="hidden" name="unitId" value={u.id} />
                  <input type="hidden" name="expectedVersion" value={u.version} />
                  <div>
                    <label htmlFor={`state-${u.unitKey}`} className={labelClass}>State of {u.unitKey}</label>
                    <select id={`state-${u.unitKey}`} name="operationalState" defaultValue={u.operationalState} className={inputClass}>
                      {INVENTORY_OPERATIONAL_STATES.map((s) => <option key={s} value={s}>{STATE_WORDS[s]}</option>)}
                    </select>
                  </div>
                  {u.kind === "HOST" ? null : (
                    <div>
                      <label htmlFor={`sell-${u.unitKey}`} className={labelClass}>Sellable, {u.unitKey}</label>
                      <select id={`sell-${u.unitKey}`} name="sellable" defaultValue={u.sellable ? "yes" : "no"} className={inputClass}>
                        <option value="yes">Yes</option>
                        <option value="no">No</option>
                      </select>
                    </div>
                  )}
                  <button type="submit" className={secondaryButtonClass} aria-label={`Save ${u.unitKey}`}>Save</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      {eligibility.eligible || live.length > 0 ? (
        <section aria-labelledby="capacity-heading" className={panelClass}>
          <h2 id="capacity-heading" className="mb-3 text-xl font-bold">Set capacity</h2>
          <p className="mb-3 max-w-2xl">
            Enter the approved numbers and dates. Nothing is filled in for you. Repeating the same entry changes nothing. A reduction is refused while an active reservation would be affected.
          </p>
          <p data-testid="illustration" className="mb-4 max-w-2xl rounded-md border border-midnight/30 p-3 text-sm">
            <strong>Illustration only, not a default.</strong> The pilot plan describes a screen with 8 paid and 2 host units on a 100 second loop. Your real figures may differ, so enter the ones that are approved.
          </p>
          <form action={setCapacityAction} aria-label="Set capacity" className="max-w-xl space-y-4">
            <input type="hidden" name="placementId" value={placement.id} />
            <input type="hidden" name="expectedVersion" value={placement.version} />
            {isWall ? (
              <p>A wall has exactly one unit, WALL-1.</p>
            ) : (
              <>
                <div>
                  <label htmlFor="cap-paid" className={labelClass}>Paid units (sellable)</label>
                  <input id="cap-paid" name="paidCount" type="number" inputMode="numeric" min={1} max={MAX_PAID_UNITS} required className={inputClass} {...invalid("paidCount")} />
                  {fieldError("paidCount")}
                </div>
                <div>
                  <label htmlFor="cap-host" className={labelClass}>Host reserved units (never sold, 0 if none)</label>
                  <input id="cap-host" name="hostCount" type="number" inputMode="numeric" min={0} max={MAX_HOST_UNITS} required className={inputClass} {...invalid("hostCount")} />
                  {fieldError("hostCount")}
                </div>
              </>
            )}
            <fieldset className="space-y-2">
              <legend className={labelClass}>First active day</legend>
              <input id="cap-from" name="activeFrom" type="date" aria-label="First active day" className={inputClass} {...invalid("activeFrom")} />
              <label className="flex items-center gap-2"><input type="checkbox" name="activeFromOpen" /> Open ended (no first day)</label>
              {fieldError("activeFrom")}
            </fieldset>
            <fieldset className="space-y-2">
              <legend className={labelClass}>Last active day (inclusive)</legend>
              <input id="cap-to" name="activeLastDay" type="date" aria-label="Last active day" className={inputClass} {...invalid("activeLastDay")} />
              <label className="flex items-center gap-2"><input type="checkbox" name="activeLastDayOpen" /> Open ended (no last day)</label>
              {fieldError("activeLastDay")}
            </fieldset>
            <button type="submit" className={primaryButtonClass}>Save capacity</button>
          </form>
        </section>
      ) : null}
    </div>
  );
}
