"use client";

import { useRef, useState } from "react";

type State = { kind: "idle" } | { kind: "pending" } | { kind: "done"; reference: string } | { kind: "open"; reference: string } | { kind: "error"; message: string };

/**
 * Renewal request. Creates a lead for Keryx to follow up; it is not a booking, a hold or a commitment. One Idempotency-Key is kept per
 * form attempt so a retry after a dropped connection cannot create a second request.
 */
export function RenewalForm({ bookingId }: { bookingId: string }) {
  const key = useRef<string>("");
  const [state, setState] = useState<State>({ kind: "idle" });
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!form.get("privacy")) return setState({ kind: "error", message: "Confirm the privacy notice to send the request." });
    if (!key.current) key.current = crypto.randomUUID();
    const body: Record<string, unknown> = { privacyAcknowledged: true };
    const brief = String(form.get("brief") ?? "").trim();
    const start = String(form.get("start") ?? "");
    const end = String(form.get("end") ?? "");
    if (brief) body.brief = brief;
    if (start) body.preferredStart = start;
    if (end) body.preferredEndExclusive = end;
    setState({ kind: "pending" });
    setFields({});
    try {
      const response = await fetch(`/api/v1/portal/bookings/${bookingId}/renewal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key.current },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      const json = (await response.json().catch(() => ({}))) as { data?: { reference?: string }; error?: { code?: string; message?: string; fields?: Record<string, string> } };
      if (response.ok && json.data?.reference) return setState({ kind: "done", reference: json.data.reference });
      if (response.status === 409 && json.error?.code === "RENEWAL_ALREADY_OPEN") {
        return setState({ kind: "open", reference: json.error.fields?.reference ?? "" });
      }
      if (response.status === 422) {
        key.current = "";
        setFields(json.error?.fields ?? {});
        return setState({ kind: "error", message: "Review the details and try again." });
      }
      if (response.status === 429) return setState({ kind: "error", message: "Too many requests. Wait a few minutes and try again." });
      if (response.status === 403) return setState({ kind: "error", message: "Only an organization admin can request a renewal." });
      setState({ kind: "error", message: "Something went wrong. Try again." });
    } catch {
      setState({ kind: "error", message: "Something went wrong. Check your connection and try again." });
    }
  }

  if (state.kind === "done") {
    return (
      <p role="status" data-testid="renewal-done" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">
        Request received. Your reference is {state.reference}. Keryx will contact you. This is a request, not a booking.
      </p>
    );
  }
  if (state.kind === "open") {
    return (
      <p role="status" data-testid="renewal-open" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
        A renewal request is already open for this campaign{state.reference ? ` (reference ${state.reference})` : ""}. Keryx will contact you about it. The details you just entered were not added.
      </p>
    );
  }
  const busy = state.kind === "pending";
  const inputClass = "touch-target block w-full rounded-md border-2 border-midnight/50 bg-white px-3 py-2 text-midnight";
  return (
    <form onSubmit={submit} aria-label="Request a renewal" className="space-y-3" noValidate>
      <div>
        <label htmlFor="renewal-brief" className="mb-1 block text-sm font-semibold">What would you like to run next? (optional)</label>
        <textarea id="renewal-brief" name="brief" rows={3} maxLength={1500} className={inputClass} aria-invalid={fields.brief ? true : undefined} aria-describedby={fields.brief ? "renewal-brief-error" : undefined} />
        {fields.brief ? <p id="renewal-brief-error" className="text-sm font-semibold">{fields.brief}</p> : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="renewal-start" className="mb-1 block text-sm font-semibold">Preferred start (optional)</label>
          <input id="renewal-start" name="start" type="date" className={inputClass} aria-invalid={fields.preferredStart ? true : undefined} aria-describedby={fields.preferredStart ? "renewal-start-error" : undefined} />
          {fields.preferredStart ? <p id="renewal-start-error" className="text-sm font-semibold">{fields.preferredStart}</p> : null}
        </div>
        <div>
          <label htmlFor="renewal-end" className="mb-1 block text-sm font-semibold">Preferred end, exclusive (optional)</label>
          <input id="renewal-end" name="end" type="date" className={inputClass} aria-invalid={fields.preferredEndExclusive ? true : undefined} aria-describedby={fields.preferredEndExclusive ? "renewal-end-error" : undefined} />
          {fields.preferredEndExclusive ? <p id="renewal-end-error" className="text-sm font-semibold">{fields.preferredEndExclusive}</p> : null}
        </div>
      </div>
      <div className="flex items-start gap-2">
        <input id="renewal-privacy" name="privacy" type="checkbox" className="mt-1 h-5 w-5" />
        <label htmlFor="renewal-privacy">I have read the <a href="/privacy" className="font-semibold underline underline-offset-2">privacy notice</a>.</label>
      </div>
      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        className="touch-target inline-flex items-center justify-center rounded-md border-2 border-teal bg-teal px-5 py-2 font-semibold text-white transition-colors hover:border-midnight hover:bg-midnight disabled:opacity-70"
      >
        {busy ? "Sending" : "Request a renewal"}
      </button>
      <div aria-live="polite">{state.kind === "error" ? <p role="alert" className="font-semibold">{state.message}</p> : null}</div>
    </form>
  );
}
