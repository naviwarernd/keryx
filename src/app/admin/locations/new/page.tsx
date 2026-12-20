import type { Metadata } from "next";
import Link from "next/link";
import { requirePageStaff } from "@/app/admin/staff";
import { Notices } from "@/components/admin/Notices";
import { SiteFields } from "@/components/admin/SiteFields";
import { linkClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { createSiteAction } from "../actions";

export const metadata: Metadata = { title: "New site", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

export default async function NewSite({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requirePageStaff();
  const query = await searchParams;
  return (
    <div className="space-y-6">
      <p><Link href="/admin/locations" className={linkClass}>Back to locations</Link></p>
      <h1 className="text-3xl font-bold sm:text-4xl">New site</h1>
      <Notices query={query} notices={{}} />
      <form action={createSiteAction} className={`${panelClass} space-y-6`} aria-label="New site">
        <SiteFields />
        <p className="text-sm">The site starts as a draft. Add placements and readiness records next.</p>
        <button type="submit" className={primaryButtonClass}>Create site</button>
      </form>
    </div>
  );
}
