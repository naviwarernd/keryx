import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDate, formatDateTime, label, toDateInput } from "@/components/admin/format";
import { inputClass, labelClass, linkClass, panelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { isPilotPortalEnabled } from "@/lib/env";
import { getLead } from "@/modules/leads/admin-service";
import { markStuck } from "@/modules/notifications/admin-service";
import { allowedTargets } from "@/modules/leads/transitions";
import { startRenewalQuoteAction } from "@/app/admin/settlements/actions";
import { SETTLEMENT_ERRORS } from "@/components/admin/settlement-text";
import { addNoteAction, assignAction, changeStateAction, followUpAction, retryOutboxAction } from "../actions";

export const metadata: Metadata = { title: "Lead", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const NOTICES: Record<string, string> = {
  state: "State updated.",
  assigned: "Owner updated.",
  followup: "Follow-up date saved.",
  "followup-cleared": "Follow-up date cleared.",
  note: "Note added.",
  retried: "Notification re-queued. A delivery attempt was made; check the status below.",
};
const ERRORS: Record<string, string> = {
  VERSION_CONFLICT: "This lead changed since you opened it. The page now shows the latest version; check it and try again.",
  INVALID_TRANSITION: "That state change is not allowed from the current state.",
  VALIDATION_ERROR: "Review the fields and try again.",
  NOT_RETRYABLE: "Only failed notifications can be retried.",
};
const FIELD_ERRORS: Record<string, string> = {
  reason: "A reason is required for Invalid, Duplicate, Lost and for reopening a lead.",
  state: "Choose a valid state change.",
  body: "Write a note between 1 and 4000 characters.",
  followUpAt: "Choose a valid date.",
  assignedStaffId: "Choose an active staff member.",
};

const ACTIONS: Record<string, string> = {
  "lead.created": "Lead received",
  LEAD_UPDATED: "Lead updated",
  LEAD_NOTE_ADDED: "Note added",
  OUTBOX_RETRY_QUEUED: "Notification re-queued",
};
const FIELD_NAMES: Record<string, string> = { state: "state", assignedStaffId: "owner", followUpAt: "follow-up date" };

function describe(action: string, metadata: unknown): string {
  const base = ACTIONS[action] ?? action;
  const m = (metadata && typeof metadata === "object" ? metadata : {}) as Record<string, unknown>;
  if (typeof m.fromState === "string" && typeof m.toState === "string") return `${base}: ${label(m.fromState)} to ${label(m.toState)}`;
  if (typeof m.fields === "string" && m.fields) {
    return `${base}: ${m.fields.split(",").map((f) => FIELD_NAMES[f] ?? f).join(", ")}`;
  }
  return base;
}

const statusWord = (state: string) => (state === "SENT" ? "Sent" : state === "FAILED" ? "Failed" : state === "PROCESSING" ? "Sending" : "Pending");

function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm font-semibold">{name}</dt>
      <dd className="break-words whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

export default async function LeadDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SearchParams> }) {
  const staff = await requirePageStaff();
  const { id } = await params;
  const query = await searchParams;
  let detail: Awaited<ReturnType<typeof getLead>>;
  try {
    detail = await getLead(getDb(), staff, id);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { lead, notes, timeline, notifications, renewal } = detail;
  const portalOn = isPilotPortalEnabled();
  const notice = NOTICES[first(query.notice) ?? ""];
  const errorCode = first(query.error) ?? first(query.serror);
  const errorText = errorCode ? (ERRORS[errorCode] ?? SETTLEMENT_ERRORS[errorCode] ?? "Something went wrong. Try again.") : undefined;
  const fieldText = first(query.field) ? FIELD_ERRORS[first(query.field) ?? ""] : undefined;
  const targets = allowedTargets(lead.state);
  const mine = lead.assignedStaffId === staff.userId;

  return (
    <div className="space-y-6">
      <p><Link href="/admin/leads" className={linkClass}>Back to leads</Link></p>
      <div>
        <h1 className="text-3xl font-bold sm:text-4xl">{lead.name}</h1>
        <p className="mt-1">{lead.reference} · {label(lead.type)} · {label(lead.state)}</p>
      </div>

      {notice ? <p role="status" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {errorText ? (
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          {errorText}{errorCode === "VERSION_CONFLICT" || !fieldText ? "" : ` ${fieldText}`}
        </p>
      ) : null}

      {renewal ? (
        <section aria-labelledby="renewal-heading" className={panelClass} data-testid="renewal-link">
          <h2 id="renewal-heading" className="mb-3 text-xl font-bold">Renewal request</h2>
          <p className="mb-3 max-w-2xl">This lead came from the advertiser portal as a renewal request (source portal_renewal). It is a request only. Nothing is booked, held or priced.</p>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Field name="Original booking">
              {portalOn ? <Link href={`/admin/bookings/${renewal.booking.id}`} className={`${linkClass} break-all`}>{renewal.booking.reference}</Link> : <span className="break-all">{renewal.booking.reference}</span>}
              {` (${label(renewal.booking.status)})`}
            </Field>
            <Field name="Renewal quote">
              {renewal.quote ? (portalOn ? <Link href={`/admin/quotes/${renewal.quote.id}`} className={`${linkClass} break-all`}>{renewal.quote.reference}</Link> : <span className="break-all">{renewal.quote.reference}</span>) : "None started"}
              {renewal.quote ? ` (${label(renewal.quote.status)})` : ""}
            </Field>
          </dl>
          {portalOn && !renewal.quote && ["NEW", "CONTACTED", "QUALIFIED"].includes(lead.state) ? (
            <form action={startRenewalQuoteAction} className="mt-4" aria-label="Start renewal quote">
              <input type="hidden" name="leadId" value={lead.id} />
              <p className="mb-3 max-w-2xl text-sm">This creates a new empty draft quote for the same organization. No price, rate or date is copied from the old booking and no capacity is held. You enter everything yourself.</p>
              <button type="submit" className={primaryButtonClass}>Start renewal quote</button>
            </form>
          ) : null}
        </section>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-labelledby="contact-heading" className={panelClass}>
          <h2 id="contact-heading" className="mb-3 text-xl font-bold">Contact</h2>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Field name="Name">{lead.name}</Field>
            <Field name="Organization">{lead.organization}</Field>
            <Field name="Email">{lead.normalizedEmail ?? "Not provided"}</Field>
            <Field name="Phone">{lead.phoneE164 ?? "Not provided"}</Field>
            <Field name="Preferred contact">{label(lead.channelPreference)}</Field>
          </dl>
        </section>

        <section aria-labelledby="request-heading" className={panelClass}>
          <h2 id="request-heading" className="mb-3 text-xl font-bold">Request</h2>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Field name="Interest">{label(lead.productInterest)}</Field>
            <Field name="Area">{lead.area ?? "Not provided"}</Field>
            <Field name="Requested dates">{lead.requestedStart ? `${lead.requestedStart} to ${lead.requestedEnd}` : "Not provided"}</Field>
            <Field name="Budget range">{lead.budgetRange ? lead.budgetRange.replaceAll("_", " ").toLowerCase() : "Not provided"}</Field>
            {lead.type === "HOST" ? (
              <>
                <Field name="Host type">{lead.hostType ? lead.hostType.replaceAll("_", " ").toLowerCase() : "Not provided"}</Field>
                <Field name="Venue category">{lead.venueCategory ?? "Not provided"}</Field>
                <Field name="Authority to host">{label(lead.authorityClaim)}</Field>
                <Field name="Equipment and hours">{lead.equipmentHoursDescription ?? "Not provided"}</Field>
              </>
            ) : null}
          </dl>
          <h3 className="mb-1 mt-4 text-sm font-semibold">Brief</h3>
          <p className="break-words whitespace-pre-wrap">{lead.brief ?? "No brief provided."}</p>
        </section>

        <section aria-labelledby="source-heading" className={panelClass}>
          <h2 id="source-heading" className="mb-3 text-xl font-bold">Source and consent</h2>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Field name="Created">{formatDateTime(lead.createdAt)}</Field>
            <Field name="Campaign source">{lead.utmSource ?? "Direct or unknown"}</Field>
            <Field name="Campaign medium">{lead.utmMedium ?? "Not provided"}</Field>
            <Field name="Campaign name">{lead.utmCampaign ?? "Not provided"}</Field>
            <Field name="Privacy notice version">{lead.consentVersion}</Field>
            <Field name="Privacy acknowledged">{formatDateTime(lead.consentAckAt)}</Field>
            <Field name="Marketing opt-in">{lead.marketingOptInAt ? formatDateTime(lead.marketingOptInAt) : "No"}</Field>
          </dl>
        </section>

        <section aria-labelledby="work-heading" className={panelClass}>
          <h2 id="work-heading" className="mb-3 text-xl font-bold">Status and owner</h2>
          <dl className="mb-4 grid gap-3 sm:grid-cols-2">
            <Field name="State">{label(lead.state)}</Field>
            <Field name="Reason">{lead.stateReason ?? "None"}</Field>
            <Field name="Owner">{lead.assignedStaffId ? (mine ? "You" : "Another staff member") : "Unassigned"}</Field>
            <Field name="Follow-up date">{formatDate(lead.followUpAt)}</Field>
          </dl>

          {targets.length > 0 ? (
            <form action={changeStateAction} className="mb-5 space-y-3" aria-label="Change state">
              <input type="hidden" name="leadId" value={lead.id} />
              <input type="hidden" name="expectedVersion" value={lead.version} />
              <div>
                <label htmlFor="s-state" className={labelClass}>New state</label>
                <select id="s-state" name="state" required className={inputClass} defaultValue="">
                  <option value="" disabled>Choose a state</option>
                  {targets.map((t) => <option key={t} value={t}>{label(t)}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="s-reason" className={labelClass}>Reason (required for Invalid, Duplicate, Lost and reopening)</label>
                <textarea id="s-reason" name="reason" rows={2} maxLength={500} className={inputClass} />
              </div>
              <button type="submit" className={primaryButtonClass}>Save state</button>
            </form>
          ) : (
            <p className="mb-5">This lead is in a final state. No further state changes are available.</p>
          )}

          <form action={assignAction} className="mb-5" aria-label="Owner">
            <input type="hidden" name="leadId" value={lead.id} />
            <input type="hidden" name="expectedVersion" value={lead.version} />
            {mine ? (
              <button type="submit" name="assignee" value="none" className={secondaryButtonClass}>Remove my ownership</button>
            ) : (
              <button type="submit" name="assignee" value="me" className={secondaryButtonClass}>Assign to me</button>
            )}
          </form>

          <form action={followUpAction} className="space-y-3" aria-label="Set follow-up">
            <input type="hidden" name="leadId" value={lead.id} />
            <input type="hidden" name="expectedVersion" value={lead.version} />
            <div>
              <label htmlFor="f-date" className={labelClass}>Follow-up date</label>
              <input id="f-date" name="followUpDate" type="date" defaultValue={toDateInput(lead.followUpAt)} className={inputClass} />
            </div>
            <div className="flex flex-wrap gap-3">
              <button type="submit" className={primaryButtonClass}>Save follow-up</button>
              {lead.followUpAt ? <button type="submit" name="intent" value="clear" formNoValidate className={secondaryButtonClass}>Clear follow-up</button> : null}
            </div>
          </form>
        </section>
      </div>

      <section aria-labelledby="notes-heading" className={panelClass}>
        <h2 id="notes-heading" className="mb-3 text-xl font-bold">Notes</h2>
        <form action={addNoteAction} className="mb-4 space-y-3" aria-label="Add note">
          <input type="hidden" name="leadId" value={lead.id} />
          <div>
            <label htmlFor="n-body" className={labelClass}>Add a note (cannot be edited later)</label>
            <textarea id="n-body" name="body" rows={3} maxLength={4000} required className={inputClass} />
          </div>
          <button type="submit" className={primaryButtonClass}>Add note</button>
        </form>
        {notes.length === 0 ? (
          <p>No notes yet. Record calls, quotes sent and decisions here.</p>
        ) : (
          <ul className="space-y-3">
            {notes.map((n) => (
              <li key={n.id} className="border-t border-midnight/15 pt-3">
                <p className="text-sm">{n.authorName} · {formatDateTime(n.createdAt)}</p>
                <p className="break-words whitespace-pre-wrap">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="notify-heading" className={panelClass}>
        <h2 id="notify-heading" className="mb-3 text-xl font-bold">Notifications</h2>
        {notifications.length === 0 ? (
          <p>No notifications are recorded for this lead.</p>
        ) : (
          <ul className="space-y-3">
            {markStuck(notifications).map((n) => (
              <li key={n.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-midnight/15 pt-3">
                <div className="break-words">
                  <p>
                    {n.kind} to {n.recipientType.toLowerCase()}: <strong>{statusWord(n.state)}</strong>
                  </p>
                  <p className="text-sm">
                    {n.attemptCount} attempt{n.attemptCount === 1 ? "" : "s"}
                    {n.state === "PENDING" || n.state === "PROCESSING" ? `, next attempt ${formatDateTime(n.nextAttemptAt)}` : ""}
                    {n.lastErrorCode ? `, last error ${n.lastErrorCode}` : ""}
                  </p>
                </div>
                {n.state === "FAILED" || n.stuck ? (
                  <form action={retryOutboxAction}>
                    <input type="hidden" name="leadId" value={lead.id} />
                    <input type="hidden" name="outboxId" value={n.id} />
                    <button type="submit" className={secondaryButtonClass}>Retry</button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-sm">Failed or stuck notifications can be retried. Email addresses are never shown here.</p>
      </section>

      <section aria-labelledby="timeline-heading" className={panelClass}>
        <h2 id="timeline-heading" className="mb-3 text-xl font-bold">Timeline</h2>
        {timeline.length === 0 ? (
          <p>No activity recorded yet.</p>
        ) : (
          <ol className="space-y-2">
            {timeline.map((e) => (
              <li key={e.id} className="break-words">
                <span className="text-sm">{formatDateTime(e.occurredAt)} · {e.actorType === "SYSTEM" ? "System" : e.actorId === staff.userId ? "You" : "Staff"}</span>
                <br />
                {describe(e.action, e.metadata)}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
