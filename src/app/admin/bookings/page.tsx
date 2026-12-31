import type { Metadata } from "next";
import Link from "next/link";
import { requirePortalFlag } from "@/app/admin/organizations/guard";
import { requirePageStaff } from "@/app/admin/staff";
import { BOOKING_ERRORS, BOOKING_STATUS_WORDS, PAYMENT_STATUS_WORDS } from "@/components/admin/booking-text";
import { formatDateTime } from "@/components/admin/format";
import { formatGhs } from "@/components/admin/quote-text";
import { inputClass, labelClass, linkClass, panelClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { BOOKING_STATUSES } from "@/db/schema/commercial";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { getBookingOperations } from "@/modules/bookings/operations";
import { listBookings } from "@/modules/bookings/service";

export const metadata: Metadata = { title: "Bookings", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const PAGE_SIZE = 25;

export default async function BookingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const query = await searchParams;
  const status = first(query.status);
  const code = first(query.error);
  const db = getDb();
  let bookings: Awaited<ReturnType<typeof listBookings>> = [];
  let filterError = false;
  try {
    bookings = await listBookings(db, staff, { limit: PAGE_SIZE, ...(status ? { status } : {}) });
  } catch (error) {
    if (error instanceof AdminError && error.code === "VALIDATION_ERROR") filterError = true;
    else throw error;
  }
  // The blocker count for the next step, computed by the same function the booking page uses. Finished bookings have no next step.
  const blockerCounts = new Map<string, number>();
  await Promise.all(
    bookings
      .filter((b) => ["CONFIRMED", "SCHEDULED", "LIVE"].includes(b.status))
      .map(async (b) => {
        const ops = await getBookingOperations(db, staff, b.id);
        const next = ops.transitions.find((t) => t.target !== "CANCELLED");
        blockerCounts.set(b.id, next?.blockers.length ?? 0);
      }),
  );

  return (
    <div className="space-y-8">
      <h1 className="text-3xl font-bold sm:text-4xl">Bookings</h1>
      <p className="max-w-2xl">
        A booking is created when a quote is confirmed, together with its invoice. Payment status is worked out from verified payments only. No payment provider is connected, and a payment screenshot never marks anything paid.
      </p>
      {code ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{BOOKING_ERRORS[code] ?? "Something went wrong. Try again."}</p> : null}
      {filterError ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">That filter is not valid.</p> : null}

      <form method="get" action="/admin/bookings" className={`${panelClass} grid gap-4 sm:grid-cols-3`} aria-label="Filter bookings">
        <div>
          <label htmlFor="f-status" className={labelClass}>State</label>
          <select id="f-status" name="status" defaultValue={status ?? ""} className={inputClass}>
            <option value="">Any state</option>
            {BOOKING_STATUSES.map((s) => <option key={s} value={s}>{BOOKING_STATUS_WORDS[s] ?? s}</option>)}
          </select>
        </div>
        <div className="flex items-end"><button type="submit" className={secondaryButtonClass}>Apply filter</button></div>
      </form>

      <section aria-labelledby="list-heading" className={panelClass}>
        <h2 id="list-heading" className="mb-3 text-xl font-bold">All bookings</h2>
        {bookings.length === 0 ? (
          <p data-testid="bookings-empty">No bookings match. A booking appears when a held quote is confirmed.</p>
        ) : (
          <ul className="divide-y divide-midnight/15" data-testid="booking-list">
            {bookings.map((b) => {
              const blockers = blockerCounts.get(b.id);
              return (
                <li key={b.id} className="space-y-1 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <Link href={`/admin/bookings/${b.id}`} className={`${linkClass} break-all`}>{b.reference}</Link>
                    <span className="inline-block rounded border border-midnight/40 px-2 py-0.5 text-sm font-semibold">{BOOKING_STATUS_WORDS[b.status] ?? b.status}</span>
                  </div>
                  <p className="break-words text-sm">
                    {b.organizationName} · {b.startDate} to {b.endDate} (end exclusive) · confirmed {formatDateTime(b.confirmedAt)}
                  </p>
                  <p className="break-words text-sm">
                    {b.invoice ? (
                      <>
                        Invoice {b.invoice.reference} {b.invoice.state === "VOID" ? "(void)" : ""} · {formatGhs(b.invoice.totalPesewas)} ·{" "}
                        <strong>{b.paymentStatus ? PAYMENT_STATUS_WORDS[b.paymentStatus] ?? b.paymentStatus : "No payment status"}</strong>
                        {b.overpaid ? " (overpaid)" : ""}
                        {b.awaitingVerification > 0 ? ` · ${b.awaitingVerification} awaiting verification` : ""}
                      </>
                    ) : (
                      "No invoice"
                    )}
                  </p>
                  <p className="text-sm font-semibold">
                    {b.blocked ? "Blocked by an open incident. " : ""}
                    {blockers === undefined ? "" : blockers === 0 ? "Next step has no blockers." : `Next step has ${blockers} ${blockers === 1 ? "blocker" : "blockers"}.`}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
