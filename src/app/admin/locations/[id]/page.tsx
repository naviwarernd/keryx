import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDate } from "@/components/admin/format";
import { Notices } from "@/components/admin/Notices";
import { SiteFields } from "@/components/admin/SiteFields";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { formatGhs } from "@/lib/money";
import { AdminError } from "@/modules/admin/errors";
import { REQUIRED_REQUIREMENTS } from "@/modules/catalog/constants";
import { toAccraDate } from "@/modules/catalog/dates";
import { getPlacement, getSettings, getSite } from "@/modules/catalog/service";
import { createPlacementAction, publishAction, readinessAction, unpublishAction, updatePlacementAction, updateSiteAction } from "../actions";

export const metadata: Metadata = { title: "Site", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  "site-created": "Site created as a draft.",
  "site-saved": "Site saved.",
  "placement-created": "Placement created as a draft.",
  "placement-saved": "Placement saved.",
  "readiness-saved": "Readiness record saved.",
  published: "Placement published. It now appears on the public locations page.",
  "unpublish-unpublish": "Placement unpublished and returned to draft.",
  "unpublish-pause": "Placement paused. It is no longer public.",
  "unpublish-archive": "Placement archived. It is no longer public.",
};
const STATES: Record<string, string> = { DRAFT: "Draft", READY: "Published", PAUSED: "Paused", ARCHIVED: "Archived" };
const REQUIREMENT_LABEL: Record<string, string> = {
  RIGHTS: "Rights to the surface",
  OWNER_AUTHORITY: "Owner authority",
  MMDA_APPROVAL: "MMDA approval",
  ROAD_CLEARANCE: "Road clearance",
  SAFETY: "Safety",
  INSURANCE: "Insurance",
};

const currentTime = (): number => Date.now();

type SiteData = Awaited<ReturnType<typeof getSite>>;
type Row = SiteData["placements"][number];

function Field({ id, name, label, value, hint, required, type = "text", inputMode, maxLength = 200 }: { id: string; name: string; label: string; value?: string | number | null; hint?: string; required?: boolean; type?: string; inputMode?: "numeric" | "decimal"; maxLength?: number }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}{required ? "" : " (optional)"}</label>
      <input id={id} name={name} type={type} inputMode={inputMode} defaultValue={value ?? ""} required={required} maxLength={maxLength} aria-describedby={hint ? `${id}-hint` : undefined} className={inputClass} />
      {hint ? <p id={`${id}-hint`} className="mt-1 text-sm">{hint}</p> : null}
    </div>
  );
}

function SpecFields({ prefix, format, p }: { prefix: string; format: "WALL" | "SCREEN"; p?: Row }) {
  const hours = (p?.operatingHoursSpec as { summary?: string } | null | undefined)?.summary;
  return (
    <>
      {format === "WALL" ? (
        <>
          <Field id={`${prefix}-w`} name="widthMm" label="Width in millimetres" value={p?.widthMm} inputMode="numeric" maxLength={9} />
          <Field id={`${prefix}-h`} name="heightMm" label="Height in millimetres" value={p?.heightMm} inputMode="numeric" maxLength={9} />
          <p className="text-sm sm:col-span-2">A wall has a capacity of 1.</p>
        </>
      ) : (
        <>
          <Field id={`${prefix}-rw`} name="resolutionWidthPx" label="Resolution width in pixels" value={p?.resolutionWidthPx} inputMode="numeric" maxLength={9} />
          <Field id={`${prefix}-rh`} name="resolutionHeightPx" label="Resolution height in pixels" value={p?.resolutionHeightPx} inputMode="numeric" maxLength={9} />
          <div>
            <label htmlFor={`${prefix}-or`} className={labelClass}>Orientation (optional)</label>
            <select id={`${prefix}-or`} name="orientation" defaultValue={p?.orientation ?? ""} className={inputClass}>
              <option value="">Not set</option>
              <option value="LANDSCAPE">Landscape</option>
              <option value="PORTRAIT">Portrait</option>
            </select>
          </div>
          <Field id={`${prefix}-cap`} name="capacity" label="Approved number of screens" value={p?.capacity} inputMode="numeric" maxLength={5} hint="A suggestion is never applied. Enter the count you have confirmed with the host." />
          <Field id={`${prefix}-hrs`} name="operatingHours" label="Operating hours, as given by the host" value={hours} hint="No hours are assumed." />
        </>
      )}
    </>
  );
}

function CommonFields({ prefix, p }: { prefix: string; p?: Row }) {
  return (
    <>
      <Field id={`${prefix}-title`} name="publicTitle" label="Public title" value={p?.publicTitle} required />
      <Field id={`${prefix}-photo`} name="photoAssetRef" label="Photo file" value={p?.photoAssetRef} hint="Path under public/, for example placements/example.jpg. The file must exist at publication." />
      <div className="sm:col-span-2">
        <label htmlFor={`${prefix}-sum`} className={labelClass}>Public summary (optional)</label>
        <textarea id={`${prefix}-sum`} name="publicSummary" rows={3} maxLength={600} defaultValue={p?.publicSummary ?? ""} className={inputClass} />
      </div>
      <div className="sm:col-span-2">
        <label htmlFor={`${prefix}-creative`} className={labelClass}>Creative specification (optional)</label>
        <textarea id={`${prefix}-creative`} name="creativeSpecPublic" rows={2} maxLength={600} defaultValue={p?.creativeSpecPublic ?? ""} className={inputClass} />
      </div>
      <Field id={`${prefix}-price`} name="price" label="Indicative price in cedis" value={p?.pricePesewas != null ? (p.pricePesewas / 100).toFixed(2) : ""} inputMode="decimal" maxLength={11} hint="Shown only if approved below and prices are allowed in Settings." />
      <div className="flex items-start gap-2 sm:pt-7">
        <input id={`${prefix}-approve`} name="pricePublishApproved" type="checkbox" defaultChecked={p?.pricePublishApproved ?? false} className="mt-1 h-5 w-5" />
        <label htmlFor={`${prefix}-approve`} className="font-semibold">Approve this price for publication</label>
      </div>
    </>
  );
}

function ReadinessChecklist({ siteId, records, now }: { siteId: string; records: SiteData["readiness"]; now: number }) {
  return (
    <section id="readiness" aria-labelledby="readiness-heading" className={panelClass}>
      <h2 id="readiness-heading" className="mb-1 text-xl font-bold">Readiness checklist</h2>
      <p className="mb-4 text-sm">Every item must be verified with an expiry, or marked not required with a reason, before a placement can be published. Nothing is assumed.</p>
      <ul className="space-y-4">
        {REQUIRED_REQUIREMENTS.map((type) => {
          const rec = records.find((r) => r.placementId === null && r.requirementType === type && ["PENDING", "VERIFIED", "NOT_REQUIRED"].includes(r.status));
          const expired = rec?.status === "VERIFIED" && !rec.noExpiry && rec.validUntil !== null && rec.validUntil.getTime() <= now;
          const summary = !rec
            ? "Not recorded"
            : rec.status === "VERIFIED"
              ? expired
                ? `Expired on ${formatDate(rec.validUntil)}`
                : rec.noExpiry
                  ? "Verified, no expiry"
                  : `Verified until ${formatDate(rec.validUntil)}`
              : rec.status === "NOT_REQUIRED"
                ? `Not required: ${rec.notRequiredReason}`
                : "Pending";
          const id = `rd-${type}`;
          return (
            <li key={type} className="rounded border border-midnight/15 p-3">
              <details>
                <summary className="touch-target flex cursor-pointer flex-wrap items-center gap-2 font-semibold">
                  <span>{REQUIREMENT_LABEL[type] ?? type}</span>
                  <span className="text-sm font-normal" data-testid={`readiness-${type}`}>{summary}</span>
                </summary>
                <form action={readinessAction} className="mt-3 grid gap-3 sm:grid-cols-2" aria-label={`Update ${REQUIREMENT_LABEL[type] ?? type}`}>
                  <input type="hidden" name="siteId" value={siteId} />
                  <input type="hidden" name="requirementType" value={type} />
                  {rec ? <input type="hidden" name="recordVersion" value={rec.version} /> : null}
                  <div>
                    <label htmlFor={`${id}-status`} className={labelClass}>Status</label>
                    <select id={`${id}-status`} name="status" defaultValue={rec?.status ?? "PENDING"} className={inputClass}>
                      <option value="PENDING">Pending</option>
                      <option value="VERIFIED">Verified</option>
                      <option value="NOT_REQUIRED">Not required</option>
                      <option value="REVOKED">Revoked</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${id}-exp`} className={labelClass}>If verified</label>
                    <select id={`${id}-exp`} name="expiry" defaultValue={rec?.noExpiry ? "none" : "date"} className={inputClass}>
                      <option value="date">Expires on the date below</option>
                      <option value="none">No expiry (explicit)</option>
                    </select>
                  </div>
                  <Field id={`${id}-date`} name="validUntil" label="Valid through (Africa/Accra date)" type="date" value={rec?.validUntil ? toAccraDate(rec.validUntil) : ""} />
                  <Field id={`${id}-reason`} name="notRequiredReason" label="Reason, if not required" value={rec?.notRequiredReason} maxLength={300} />
                  <Field id={`${id}-ref`} name="privateReference" label="Reference (staff only)" value={rec?.privateReference} />
                  <Field id={`${id}-notes`} name="privateNotes" label="Notes (staff only)" value={rec?.privateNotes} maxLength={2000} />
                  <div className="sm:col-span-2">
                    <button type="submit" className={secondaryButtonClass}>Save {REQUIREMENT_LABEL[type]?.toLowerCase()}</button>
                  </div>
                </form>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PlacementView({ siteId, p, missing, allowPrice }: { siteId: string; p: Row; missing: Array<{ code: string; message: string }>; allowPrice: boolean }) {
  const live = p.state === "READY";
  const priceShown = allowPrice && p.pricePublishApproved && p.pricePesewas !== null;
  return (
    <li id={p.id} className={panelClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-bold">{p.publicTitle}</h3>
        <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold">{STATES[p.state]}</span>
      </div>
      <p className="text-sm">{p.format === "WALL" ? "Wall" : "Screen"} &middot; slug {p.publicSlug}</p>

      <section aria-label={`Publish preview for ${p.publicTitle}`} className="mt-4 rounded border-2 border-midnight/20 p-3" data-testid={`preview-${p.publicSlug}`}>
        <h4 className="font-bold">Publish preview</h4>
        {missing.length === 0 ? (
          <p className="mt-1">All checks pass.{live ? " This placement is live." : " This placement can be published."}</p>
        ) : (
          <>
            <p className="mt-1 font-semibold">{live ? "A check no longer passes. Public pages exclude it until fixed." : "Not ready to publish. Missing:"}</p>
            <ul className="mt-1 list-disc pl-5">
              {missing.map((m) => <li key={m.code}>{m.message}</li>)}
            </ul>
          </>
        )}
        <p className="mt-2 text-sm">
          Public page: <Link href={`/locations/${p.publicSlug}`} className={linkClass}>/locations/{p.publicSlug}</Link>{live ? "" : " (returns not found until published)"}.
          {" "}Price on page: {priceShown ? `${formatGhs(p.pricePesewas!)} (indicative, before applicable taxes; production extra)` : "not shown"}.
          {p.pricePesewas !== null && !priceShown ? (!p.pricePublishApproved ? " The price is not approved for publication." : " Prices are switched off in Settings.") : ""}
        </p>
      </section>

      {p.state !== "ARCHIVED" ? (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {!live && missing.length === 0 ? (
            <form action={publishAction} className="space-y-2" aria-label={`Publish ${p.publicTitle}`}>
              <input type="hidden" name="siteId" value={siteId} />
              <input type="hidden" name="placementId" value={p.id} />
              <input type="hidden" name="expectedVersion" value={p.version} />
              <label htmlFor={`pub-${p.id}`} className={labelClass}>Sign-off reason (required)</label>
              <input id={`pub-${p.id}`} name="reason" required maxLength={300} className={inputClass} />
              <button type="submit" className={primaryButtonClass}>Publish</button>
            </form>
          ) : null}
          {live || p.state === "PAUSED" ? (
            <form action={unpublishAction} className="space-y-2" aria-label={`Remove ${p.publicTitle} from public pages`}>
              <input type="hidden" name="siteId" value={siteId} />
              <input type="hidden" name="placementId" value={p.id} />
              <input type="hidden" name="expectedVersion" value={p.version} />
              <label htmlFor={`unp-act-${p.id}`} className={labelClass}>Action</label>
              <select id={`unp-act-${p.id}`} name="action" className={inputClass} defaultValue="unpublish">
                <option value="unpublish">Unpublish (back to draft)</option>
                {live ? <option value="pause">Pause</option> : null}
                <option value="archive">Archive</option>
              </select>
              <label htmlFor={`unp-${p.id}`} className={labelClass}>Reason (required)</label>
              <input id={`unp-${p.id}`} name="reason" required maxLength={300} className={inputClass} />
              <button type="submit" className={secondaryButtonClass}>Apply</button>
            </form>
          ) : null}
        </div>
      ) : null}

      {p.state !== "ARCHIVED" ? (
        <details className="mt-4">
          <summary className="touch-target cursor-pointer font-semibold">Edit placement</summary>
          <form action={updatePlacementAction} className="mt-3 grid gap-3 sm:grid-cols-2" aria-label={`Edit ${p.publicTitle}`}>
            <input type="hidden" name="siteId" value={siteId} />
            <input type="hidden" name="placementId" value={p.id} />
            <input type="hidden" name="format" value={p.format} />
            <input type="hidden" name="expectedVersion" value={p.version} />
            <CommonFields prefix={`pl-${p.id}`} p={p} />
            <SpecFields prefix={`pl-${p.id}`} format={p.format} p={p} />
            <div className="sm:col-span-2">
              <button type="submit" className={primaryButtonClass}>Save placement</button>
            </div>
          </form>
        </details>
      ) : null}
    </li>
  );
}

export default async function SiteEditor({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const staff = await requirePageStaff();
  const { id } = await params;
  const query = await searchParams;
  const db = getDb();
  let data: SiteData;
  try {
    data = await getSite(db, staff, id);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { site, placements, readiness } = data;
  const settings = await getSettings(db, staff);
  // Evaluate each placement with the signed-in staff member so the preview matches the publish gate.
  const previews = await Promise.all(
    placements.map(async (p) => ({ p, missing: (await getPlacement(db, staff, p.id)).missing })),
  );

  return (
    <div className="space-y-6">
      <p><Link href="/admin/locations" className={linkClass}>Back to locations</Link></p>
      <div>
        <h1 className="text-3xl font-bold sm:text-4xl">{site.internalName}</h1>
        <p className="mt-1">{site.area}, {site.city} &middot; {STATES[site.state]}</p>
      </div>
      <Notices query={query} notices={NOTICES} />

      <section id="site" aria-labelledby="site-heading" className={panelClass}>
        <h2 id="site-heading" className="mb-3 text-xl font-bold">Site details</h2>
        <form action={updateSiteAction} className="space-y-4" aria-label="Site details">
          <input type="hidden" name="siteId" value={site.id} />
          <input type="hidden" name="expectedVersion" value={site.version} />
          <SiteFields values={site} />
          <button type="submit" className={primaryButtonClass}>Save site</button>
        </form>
      </section>

      <ReadinessChecklist siteId={site.id} records={readiness} now={currentTime()} />

      <section aria-labelledby="placements-heading" className="space-y-4">
        <h2 id="placements-heading" className="text-xl font-bold">Placements</h2>
        {previews.length === 0 ? (
          <p className={panelClass} data-testid="no-placements">No placements yet. Add the first one below.</p>
        ) : (
          <ul className="space-y-4">
            {previews.map(({ p, missing }) => (
              <PlacementView key={p.id} siteId={site.id} p={p} missing={missing} allowPrice={settings.allowPriceDisplay} />
            ))}
          </ul>
        )}

        <details id="new-placement" className={panelClass} open={query.at === "new-placement" || previews.length === 0}>
          <summary className="touch-target cursor-pointer text-lg font-bold">Add a placement</summary>
          <NewPlacementForm siteId={site.id} />
        </details>
      </section>
    </div>
  );
}

function NewPlacementForm({ siteId }: { siteId: string }) {
  return (
    <div className="mt-4 space-y-6">
      {(["WALL", "SCREEN"] as const).map((format) => (
        <form key={format} action={createPlacementAction} className="grid gap-3 sm:grid-cols-2" aria-label={`New ${format === "WALL" ? "wall" : "screen"} placement`}>
          <h3 className="text-lg font-bold sm:col-span-2">{format === "WALL" ? "New wall" : "New screen"}</h3>
          <input type="hidden" name="siteId" value={siteId} />
          <input type="hidden" name="format" value={format} />
          <Field id={`new-${format}-slug`} name="publicSlug" label="Placement slug" required hint="Lowercase letters, numbers and hyphens. Cannot change after publication." maxLength={80} />
          <CommonFields prefix={`new-${format}`} />
          <SpecFields prefix={`new-${format}`} format={format} />
          <div className="sm:col-span-2">
            <button type="submit" className={secondaryButtonClass}>Add {format === "WALL" ? "wall" : "screen"}</button>
          </div>
        </form>
      ))}
    </div>
  );
}
