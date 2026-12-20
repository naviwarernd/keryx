import type { Metadata } from "next";
import Link from "next/link";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDate } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { listOrganizations } from "@/modules/organizations/service";
import { createOrganizationAction } from "./actions";
import { requirePortalFlag } from "./guard";

export const metadata: Metadata = { title: "Organizations", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  VALIDATION_ERROR: "Enter a display name of 1 to 160 characters. Billing fields are optional.",
  FORBIDDEN: "Your staff role cannot create organizations.",
};

export default async function OrganizationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const code = typeof query.error === "string" ? query.error : undefined;
  const organizations = await listOrganizations(getDb(), staff);

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Organizations</h1>
      <p className="max-w-2xl">
        Advertiser organizations and the people invited to see their portal. Invitation links are handed over by you, by hand. Keryx does not email them.
      </p>
      {code ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{ERRORS[code] ?? "Something went wrong. Try again."}</p> : null}

      <section aria-labelledby="list-heading" className={panelClass}>
        <h2 id="list-heading" className="mb-3 text-xl font-bold">All organizations</h2>
        {organizations.length === 0 ? (
          <p>No organizations yet. Create the first one below. Nothing here is sample data.</p>
        ) : (
          <ul className="divide-y divide-midnight/15">
            {organizations.map((org) => (
              <li key={org.id} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
                <Link href={`/admin/organizations/${org.id}`} className={`${linkClass} break-words`}>{org.displayName}</Link>
                <span className="text-sm">{org.lifecycle === "ACTIVE" ? "Active" : "Not active"} · created {formatDate(org.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="create-heading" className={panelClass}>
        <h2 id="create-heading" className="mb-3 text-xl font-bold">Create an organization</h2>
        <form action={createOrganizationAction} className="max-w-xl space-y-4" aria-label="Create organization">
          <div>
            <label htmlFor="o-name" className={labelClass}>Display name</label>
            <input id="o-name" name="displayName" required maxLength={160} className={inputClass} />
          </div>
          <div>
            <label htmlFor="o-billing-name" className={labelClass}>Billing name (optional)</label>
            <input id="o-billing-name" name="billingName" maxLength={160} className={inputClass} />
          </div>
          <div>
            <label htmlFor="o-billing-contact" className={labelClass}>Billing contact (optional)</label>
            <input id="o-billing-contact" name="billingContact" maxLength={200} className={inputClass} />
          </div>
          <button type="submit" className={primaryButtonClass}>Create organization</button>
        </form>
      </section>
    </div>
  );
}
