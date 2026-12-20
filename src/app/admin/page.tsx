import Link from "next/link";
import { panelClass, linkClass } from "@/components/admin/styles";
import { label } from "@/components/admin/format";
import { getDb } from "@/db/client";
import { LEAD_STATES } from "@/modules/leads/constants";
import { overviewCounts } from "@/modules/leads/admin-service";
import { requirePageStaff } from "@/app/admin/staff";

export const dynamic = "force-dynamic";

function Stat({ name, value, href }: { name: string; value: number; href?: string }) {
  return (
    <div className="rounded-lg border border-midnight/15 bg-white p-4">
      <dt className="text-sm font-semibold">{href ? <Link href={href} className={linkClass}>{name}</Link> : name}</dt>
      <dd className="mt-1 text-3xl font-bold">{value}</dd>
    </div>
  );
}

export default async function AdminOverview() {
  // Checked again here: the layout is not the only guard for this page.
  const staff = await requirePageStaff();
  const counts = await overviewCounts(getDb(), staff);

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Overview</h1>

      {counts.total === 0 ? (
        <section aria-labelledby="empty-heading" className={panelClass}>
          <h2 id="empty-heading" className="mb-2 text-xl font-bold">No leads yet</h2>
          <p className="max-w-2xl">
            New enquiries from the advertiser quote form and the partner form appear here as soon as they are submitted. All counters below
            are real and stay at zero until then. Check that the forms are switched on and open them to send a test enquiry.
          </p>
          <p className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
            <Link href="/request-quote" className={linkClass}>Open the quote form</Link>
            <Link href="/partners" className={linkClass}>Open the partner form</Link>
          </p>
        </section>
      ) : null}

      <section aria-labelledby="stage-heading">
        <h2 id="stage-heading" className="mb-3 text-xl font-bold">Leads by stage</h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          <Stat name="All leads" value={counts.total} href="/admin/leads" />
          {LEAD_STATES.map((state) => (
            <Stat key={state} name={label(state)} value={counts.byState[state]} href={`/admin/leads?state=${state}`} />
          ))}
        </dl>
      </section>

      <section aria-labelledby="window-heading">
        <h2 id="window-heading" className="mb-3 text-xl font-bold">Received</h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat name="Today (UTC)" value={counts.created.today} />
          <Stat name="Last 7 days" value={counts.created.last7Days} />
          <Stat name="Last 30 days" value={counts.created.last30Days} />
        </dl>
      </section>

      <section aria-labelledby="follow-heading">
        <h2 id="follow-heading" className="mb-3 text-xl font-bold">Follow-ups</h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Stat name="Overdue follow-ups" value={counts.followUps.overdue} />
          <Stat name="Due in the next 7 days" value={counts.followUps.next7Days} />
          <Stat name="Open leads without an owner" value={counts.unassignedOpen} />
        </dl>
        <p className="mt-3 text-sm">
          Follow-ups count open leads (New, Contacted, Qualified) that have a follow-up date. Set the date on the lead page.
        </p>
      </section>
    </div>
  );
}
