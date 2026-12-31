import Link from "next/link";
import { panelClass, linkClass } from "@/components/admin/styles";
import { label } from "@/components/admin/format";
import { getDb } from "@/db/client";
import { LEAD_STATES } from "@/modules/leads/constants";
import { overviewCounts } from "@/modules/leads/admin-service";
import { requirePageStaff } from "@/app/admin/staff";
import { isPilotPortalEnabled } from "@/lib/env";
import { operationsCounts } from "@/modules/bookings/service";
import { outboxCounts } from "@/modules/notifications/admin-service";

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
  const mail = await outboxCounts(getDb(), staff);
  const ops = isPilotPortalEnabled() ? await operationsCounts(getDb(), staff) : null;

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

      {ops ? (
        <section aria-labelledby="ops-heading" data-testid="operations-counters">
          <h2 id="ops-heading" className="mb-3 text-xl font-bold">Operations</h2>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat name="Payments awaiting verification" value={ops.paymentsAwaitingVerification} href="/admin/bookings" />
            <Stat name="Open incidents" value={ops.openIncidents} href="/admin/incidents?state=OPEN" />
          </dl>
          <p className="mt-3 text-sm">Counts only, read live from the database. Holds due and approvals expiring are not counted here yet.</p>
        </section>
      ) : null}

      <section aria-labelledby="mail-heading">
        <h2 id="mail-heading" className="mb-3 text-xl font-bold">Notifications</h2>
        {mail.pendingOver30Min > 0 ? (
          <p role="status" className="mb-3 rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
            {mail.pendingOver30Min} notification{mail.pendingOver30Min === 1 ? " has" : "s have"} been pending for more than 30 minutes.{" "}
            <Link href="/admin/outbox?state=PENDING" className={linkClass}>Open the outbox</Link>
          </p>
        ) : null}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat name="Pending" value={mail.pending} href="/admin/outbox?state=PENDING" />
          <Stat name="Pending over 30 minutes" value={mail.pendingOver30Min} href="/admin/outbox?state=PENDING" />
          <Stat name="Failed" value={mail.failed} href="/admin/outbox?state=FAILED" />
          <Stat name="Sent" value={mail.sent} href="/admin/outbox?state=SENT" />
        </dl>
        <p className="mt-3 text-sm">Counts only. Open the outbox to retry failed or stuck notifications.</p>
      </section>
    </div>
  );
}
