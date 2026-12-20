import type { Metadata } from "next";
import { requirePageStaff } from "@/app/admin/staff";
import { Notices } from "@/components/admin/Notices";
import { inputClass, labelClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { getSettings } from "@/modules/catalog/service";
import { updateSettingsAction } from "./actions";

export const metadata: Metadata = { title: "Settings", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const staff = await requirePageStaff();
  const query = await searchParams;
  const s = await getSettings(getDb(), staff);
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Settings</h1>
      <p className="max-w-3xl">Public configuration only. Credentials and keys are never stored or shown here.</p>
      <Notices query={query} notices={{ saved: "Settings saved." }} />
      <form action={updateSettingsAction} className={`${panelClass} max-w-2xl space-y-5`} aria-label="Public settings">
        <input type="hidden" name="expectedVersion" value={s.version} />
        <div className="flex items-start gap-2">
          <input id="allowPriceDisplay" name="allowPriceDisplay" type="checkbox" defaultChecked={s.allowPriceDisplay} className="mt-1 h-5 w-5" />
          <div>
            <label htmlFor="allowPriceDisplay" className="font-semibold">Allow approved prices on public pages</label>
            <p className="text-sm">A price still appears only for placements where it was approved for publication.</p>
          </div>
        </div>
        <div>
          <label htmlFor="contactEmail" className={labelClass}>Public contact email (optional)</label>
          <input id="contactEmail" name="contactEmail" type="email" maxLength={200} defaultValue={s.contactEmail ?? ""} className={inputClass} />
        </div>
        <div>
          <label htmlFor="contactWhatsapp" className={labelClass}>Public WhatsApp number (optional)</label>
          <input id="contactWhatsapp" name="contactWhatsapp" inputMode="tel" maxLength={20} defaultValue={s.contactWhatsapp ?? ""} aria-describedby="wa-hint" className={inputClass} />
          <p id="wa-hint" className="mt-1 text-sm">International format, for example +233...</p>
        </div>
        <div>
          <label htmlFor="termsVersion" className={labelClass}>Terms version (optional)</label>
          <input id="termsVersion" name="termsVersion" maxLength={60} defaultValue={s.termsVersion ?? ""} className={inputClass} />
        </div>
        <div>
          <label htmlFor="founderContent" className={labelClass}>Founder content (optional)</label>
          <textarea id="founderContent" name="founderContent" rows={5} maxLength={4000} defaultValue={s.founderContent ?? ""} className={inputClass} />
        </div>
        <button type="submit" className={primaryButtonClass}>Save settings</button>
      </form>
    </div>
  );
}
