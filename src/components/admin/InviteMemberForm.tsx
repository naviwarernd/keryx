"use client";

import { useRef, useState } from "react";
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from "./styles";

type Issued = { link: string; expiresAt: string; email: string };

const ERROR_TEXT: Record<string, string> = {
  VALIDATION_ERROR: "Enter a valid email address and choose a role.",
  INVALID_TRANSITION: "Only an active organization can receive invitations.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
  FORBIDDEN: "Your staff role cannot invite members.",
};

/**
 * Creates an invitation through the staff API and shows the one-time acceptance link in this page only.
 * The token lives in component state: it is not stored, not put in a URL query and not sent anywhere else.
 * Reloading or leaving the page discards it; issue a new invitation if the link is lost.
 */
export function InviteMemberForm({ organizationId }: { organizationId: string }) {
  const [issued, setIssued] = useState<Issued | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [copied, setCopied] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setPending(true);
    setError(null);
    setCopied(false);
    try {
      const response = await fetch(`/api/v1/admin/organizations/${organizationId}/invite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: String(data.get("email") ?? ""), role: String(data.get("role") ?? "") }),
        cache: "no-store",
      });
      const body = (await response.json()) as { data?: { token: string; expiresAt: string }; error?: { code: string } };
      if (!response.ok || !body.data) {
        setIssued(null);
        setError(ERROR_TEXT[body.error?.code ?? ""] ?? "The invitation could not be created. Try again.");
        return;
      }
      setIssued({
        link: `${window.location.origin}/portal/accept#token=${body.data.token}`,
        expiresAt: new Date(body.data.expiresAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Accra" }),
        email: String(data.get("email") ?? "").trim().toLowerCase(),
      });
      form.reset();
    } catch {
      setError("The invitation could not be created. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.link);
      setCopied(true);
    } catch {
      linkRef.current?.select();
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="max-w-xl space-y-4" aria-label="Invite a member">
        <div>
          <label htmlFor="i-email" className={labelClass}>Email address (must be the invitee&apos;s verified Google email)</label>
          <input id="i-email" name="email" type="email" required maxLength={254} autoComplete="off" className={inputClass} />
        </div>
        <div>
          <label htmlFor="i-role" className={labelClass}>Role</label>
          <select id="i-role" name="role" required defaultValue="ADVERTISER_VIEWER" className={inputClass}>
            <option value="ADVERTISER_VIEWER">Viewer (read only)</option>
            <option value="ADVERTISER_ADMIN">Admin (can also upload and request renewals)</option>
          </select>
        </div>
        <button type="submit" disabled={pending} aria-busy={pending} className={`${primaryButtonClass} disabled:opacity-70`}>
          {pending ? "Creating" : "Create invitation"}
        </button>
      </form>
      {error ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{error}</p> : null}
      {issued ? (
        <div role="status" data-testid="invitation-link-panel" className="space-y-3 rounded-lg border-2 border-teal bg-white p-4">
          <h3 className="text-lg font-bold">Invitation created for {issued.email}</h3>
          <p>
            Copy this link now and send it to the invitee yourself. It is shown only once and cannot be recovered. It works once, for the
            Google account with this email, until {issued.expiresAt} (Accra time). Keryx does not email it.
          </p>
          <label htmlFor="i-link" className={labelClass}>One-time acceptance link</label>
          <input id="i-link" ref={linkRef} readOnly value={issued.link} data-testid="invitation-link" className={inputClass} onFocus={(e) => e.currentTarget.select()} />
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={copy} className={secondaryButtonClass}>Copy link</button>
            <button type="button" onClick={() => setIssued(null)} className={secondaryButtonClass}>I have copied it, hide the link</button>
            {copied ? <span aria-live="polite" className="font-semibold">Copied</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
