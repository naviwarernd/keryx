import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { DELIVERY_ERRORS, DELIVERY_NOTICES } from "@/components/admin/delivery-text";
import { DeliveryImport } from "@/components/admin/DeliveryImport";
import { formatDateTime } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { listCreatives } from "@/modules/creatives/service";
import { listImportBatches, listMappings } from "@/modules/delivery/service";
import { listInventory } from "@/modules/inventory/service";
import { createCreativeMappingAction, createDeviceMappingAction, deactivateMappingAction } from "./actions";

export const metadata: Metadata = { title: "Delivery", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const short = (id: string) => id.slice(0, 8);

export default async function DeliveryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const db = getDb();
  let batches: Awaited<ReturnType<typeof listImportBatches>>;
  let mappings: Awaited<ReturnType<typeof listMappings>>;
  let placements: Awaited<ReturnType<typeof listInventory>>;
  let versions: Awaited<ReturnType<typeof listCreatives>>;
  try {
    [batches, mappings, placements, versions] = await Promise.all([listImportBatches(db, staff, { limit: 50 }), listMappings(db, staff), listInventory(db, staff), listCreatives(db, staff, { status: "APPROVED", limit: 100 })]);
  } catch (error) {
    if (error instanceof AdminError && (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")) notFound();
    throw error;
  }
  const screens = placements.filter((p) => p.format === "SCREEN");
  const notice = DELIVERY_NOTICES[first(query.dnotice) ?? ""];
  const code = first(query.derror);
  const activeDevices = mappings.devices.filter((d) => d.active);
  const activeCreatives = mappings.creatives.filter((c) => c.active);

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Delivery</h1>
      <p className="max-w-2xl">
        Screen play logs are imported here, checked, and kept as events. Keryx counts completed plays only. It never fills a gap, and it does not measure viewers, impressions or sales. Reports are drafted and published on each{" "}
        <Link href="/admin/bookings" className={linkClass}>booking</Link>.
      </p>
      <p className="max-w-2xl rounded-lg border-2 border-midnight bg-white p-3 text-sm" data-testid="delivery-sample-note">
        No real vendor export has been validated yet. Anything you see in tests or screenshots is a synthetic fixture.
      </p>
      {notice ? <p role="status" data-testid="delivery-notice" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {code ? <p role="alert" data-testid="delivery-error" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{DELIVERY_ERRORS[code] ?? "Something went wrong. Try again."}</p> : null}

      <section aria-labelledby="import-heading" className={panelClass}>
        <h2 id="import-heading" className="mb-2 text-xl font-bold">Import a screen log</h2>
        <p className="mb-4 max-w-2xl">Run a dry run first. It shows how many rows would be stored and why the others are rejected, and writes nothing. Apply stores only the validated completed plays.</p>
        <DeliveryImport />
      </section>

      <section aria-labelledby="batches-heading" className={panelClass}>
        <h2 id="batches-heading" className="mb-3 text-xl font-bold">Import batches</h2>
        {batches.length === 0 ? (
          <p data-testid="batches-empty">No logs have been imported yet. No log data means delivery counts are unavailable, not zero.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] border-collapse text-left text-sm" data-testid="batch-table">
              <caption className="sr-only">Applied import batches, newest first</caption>
              <thead>
                <tr>
                  {["Applied", "Source", "Rows", "Stored", "Duplicates", "Rejected", "Declared coverage", "File sha256"].map((h) => <th key={h} scope="col" className="border-b-2 border-midnight/30 py-2 pr-3">{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} data-testid="batch-row">
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{formatDateTime(b.createdAt)}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top break-all">{b.sourceSystem}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{b.rowsParsed}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{b.rowsInserted}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{b.rowsDuplicate}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{b.rowsRejected}</td>
                    <td className="border-b border-midnight/15 py-2 pr-3 align-top">{formatDateTime(b.coverageStart)} to {formatDateTime(b.coverageEnd)}</td>
                    <td className="border-b border-midnight/15 py-2 align-top break-all font-mono text-xs">{b.fileSha256.slice(0, 16)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="devices-heading" className={panelClass}>
        <h2 id="devices-heading" className="mb-2 text-xl font-bold">Device mapping</h2>
        <p className="mb-3 max-w-2xl">Tell Keryx which screen placement each device id in the vendor export belongs to. The ids are free text you copy from the vendor. Only one active mapping per id.</p>
        {activeDevices.length === 0 ? (
          <p data-testid="devices-empty">No devices are mapped yet.</p>
        ) : (
          <ul className="mb-4 divide-y divide-midnight/15" data-testid="device-list">
            {activeDevices.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-all"><span className="font-semibold">{d.deviceRef}</span> ({d.sourceSystem}) maps to placement {short(d.placementId)}</span>
                <form action={deactivateMappingAction} aria-label={`Deactivate device ${d.deviceRef}`}>
                  <input type="hidden" name="mappingId" value={d.id} />
                  <input type="hidden" name="kind" value="DEVICE" />
                  <button type="submit" className={secondaryButtonClass}>Deactivate</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={createDeviceMappingAction} aria-label="Map a device" className="grid max-w-3xl gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor="dm-source" className={labelClass}>Source system name</label>
            <input id="dm-source" name="sourceSystem" className={inputClass} maxLength={64} autoComplete="off" />
          </div>
          <div className="min-w-0">
            <label htmlFor="dm-device" className={labelClass}>Device id in the vendor export</label>
            <input id="dm-device" name="deviceRef" className={inputClass} maxLength={200} autoComplete="off" />
          </div>
          <div className="min-w-0 sm:col-span-2">
            <label htmlFor="dm-placement" className={labelClass}>Screen placement</label>
            <select id="dm-placement" name="placementId" className={inputClass}>
              {screens.map((p) => <option key={p.placementId} value={p.placementId}>{p.title} ({p.siteTitle})</option>)}
            </select>
          </div>
          <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass} disabled={screens.length === 0}>Save device mapping</button></div>
        </form>
      </section>

      <section aria-labelledby="creatives-heading" className={panelClass}>
        <h2 id="creatives-heading" className="mb-2 text-xl font-bold">Creative mapping</h2>
        <p className="mb-3 max-w-2xl">Tell Keryx which approved creative version each vendor creative or playlist id shows. Plays are counted only after the creative was approved.</p>
        {activeCreatives.length === 0 ? (
          <p data-testid="creatives-map-empty">No creatives are mapped yet.</p>
        ) : (
          <ul className="mb-4 divide-y divide-midnight/15" data-testid="creative-map-list">
            {activeCreatives.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0 break-all"><span className="font-semibold">{c.vendorCreativeId}</span> ({c.sourceSystem}) maps to creative version {short(c.creativeVersionId)}</span>
                <form action={deactivateMappingAction} aria-label={`Deactivate creative ${c.vendorCreativeId}`}>
                  <input type="hidden" name="mappingId" value={c.id} />
                  <input type="hidden" name="kind" value="CREATIVE" />
                  <button type="submit" className={secondaryButtonClass}>Deactivate</button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <form action={createCreativeMappingAction} aria-label="Map a creative" className="grid max-w-3xl gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <label htmlFor="cm-source" className={labelClass}>Source system name</label>
            <input id="cm-source" name="sourceSystem" className={inputClass} maxLength={64} autoComplete="off" />
          </div>
          <div className="min-w-0">
            <label htmlFor="cm-vendor" className={labelClass}>Creative or playlist id in the vendor export</label>
            <input id="cm-vendor" name="vendorCreativeId" className={inputClass} maxLength={200} autoComplete="off" />
          </div>
          <div className="min-w-0 sm:col-span-2">
            <label htmlFor="cm-version" className={labelClass}>Approved creative version</label>
            <select id="cm-version" name="creativeVersionId" className={inputClass}>
              {versions.map((v) => <option key={v.id} value={v.id}>{v.bookingReference} version {v.versionNo} ({short(v.id)})</option>)}
            </select>
          </div>
          <div className="sm:col-span-2"><button type="submit" className={primaryButtonClass} disabled={versions.length === 0}>Save creative mapping</button></div>
        </form>
      </section>
    </div>
  );
}
