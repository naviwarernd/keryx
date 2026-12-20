import type { Metadata } from "next";
import Link from "next/link";
import { requirePageStaff } from "@/app/admin/staff";
import { retryOutboxAction } from "@/app/admin/leads/actions";
import { formatDateTime } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { OUTBOX_STATES } from "@/db/schema";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { decodeCursor } from "@/modules/leads/query";
import { listOutbox, markStuck, type OutboxState } from "@/modules/notifications/admin-service";

export const metadata: Metadata = { title: "Outbox", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const WORDS: Record<string, string> = { PENDING: "Pending", PROCESSING: "Sending", SENT: "Sent", FAILED: "Failed" };

export default async function OutboxPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const staff = await requirePageStaff();
  const raw = await searchParams;
  const stateParam = first(raw.state);
  const state = OUTBOX_STATES.find((s) => s === stateParam) as OutboxState | undefined;
  const cursorParam = first(raw.cursor);
  const cursor = cursorParam ? decodeCursor(cursorParam) : null;
  const page = await listOutbox(getDb(), staff, { state, cursor, limit: 25 });
  const items = markStuck(page.items);
  const nextCursor = page.nextCursor;
  const nextHref = nextCursor ? `/admin/outbox?${new URLSearchParams({ ...(state ? { state } : {}), cursor: nextCursor }).toString()}` : null;

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Outbox</h1>
      <p className="max-w-2xl">
        Email notifications queued for sending. This page shows delivery status only, never email addresses or message text.
        Failed notifications, and pending ones stuck for over 15 minutes, can be retried.
      </p>

      <form method="get" action="/admin/outbox" className={`${panelClass} flex flex-wrap items-end gap-4`} aria-label="Filter outbox">
        <div>
          <label htmlFor="o-state" className={labelClass}>Status</label>
          <select id="o-state" name="state" defaultValue={state ?? ""} className={inputClass}>
            <option value="">All</option>
            {OUTBOX_STATES.map((s) => <option key={s} value={s}>{WORDS[s]}</option>)}
          </select>
        </div>
        <button type="submit" className={primaryButtonClass}>Apply filter</button>
        <Link href="/admin/outbox" className={secondaryButtonClass}>Clear filter</Link>
      </form>

      {items.length === 0 ? (
        <section aria-labelledby="o-empty" className={panelClass}>
          <h2 id="o-empty" className="mb-2 text-xl font-bold">No notifications</h2>
          <p>{state ? "Nothing has this status." : "Notifications appear here once a lead is received."}</p>
        </section>
      ) : (
        <ul className="space-y-3" aria-label="Notifications, newest first">
          {items.map((n) => {
            const stuck = n.stuck;
            return (
              <li key={n.id} className={`${panelClass} flex flex-wrap items-center justify-between gap-3`}>
                <div className="break-words">
                  <p className="font-semibold">{n.kind} to {n.recipientType.toLowerCase()}: {WORDS[n.state] ?? n.state}{stuck ? " (stuck)" : ""}</p>
                  <p className="text-sm">
                    {n.attemptCount} attempt{n.attemptCount === 1 ? "" : "s"}
                    {n.state === "PENDING" || n.state === "PROCESSING" ? `, next attempt ${formatDateTime(n.nextAttemptAt)}` : ""}
                    {n.lastErrorCode ? `, last error ${n.lastErrorCode}` : ""}
                    {`, queued ${formatDateTime(n.createdAt)}`}
                  </p>
                  <p className="text-sm"><Link href={`/admin/leads/${n.resourceId}`} className={linkClass}>Open lead</Link></p>
                </div>
                {n.state === "FAILED" || stuck ? (
                  <form action={retryOutboxAction}>
                    <input type="hidden" name="leadId" value={n.resourceId} />
                    <input type="hidden" name="outboxId" value={n.id} />
                    <button type="submit" className={secondaryButtonClass}>Retry</button>
                  </form>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {nextHref ? <p><Link href={nextHref} rel="next" className={secondaryButtonClass}>Next page</Link></p> : null}
    </div>
  );
}
