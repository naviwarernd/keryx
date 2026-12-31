"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { inputClass, labelClass, primaryButtonClass } from "@/components/admin/styles";

const ALLOWED = ["image/jpeg", "image/png"] as const;
const MAX_BYTES = 10 * 1024 * 1024;

const KINDS = [
  { value: "WALL_POSTED", label: "Posted" },
  { value: "WALL_INSPECTION", label: "Inspection" },
  { value: "WALL_REMOVED", label: "Removed" },
] as const;

const METHODS = [
  { value: "ON_SITE_VISIT", label: "On-site visit" },
  { value: "GPS_METADATA_CHECKED", label: "GPS metadata checked" },
  { value: "HOST_CONFIRMED", label: "Host confirmed" },
  { value: "LANDMARK_MATCHED_TO_SITE_RECORD", label: "Landmark matched to the site record" },
  { value: "OTHER_DOCUMENTED", label: "Other (documented elsewhere)" },
] as const;

type State = { kind: "idle" } | { kind: "pending"; step: string } | { kind: "success" } | { kind: "error"; message: string };
type ApiBody = { data?: Record<string, unknown>; error?: { code?: string; message?: string } };

const post = async (url: string, body: unknown): Promise<{ status: number; body: ApiBody }> => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as ApiBody };
};

/**
 * Staff upload of wall evidence (ADR 0012): upload token, direct upload to the private store, then the evidence record (the server verifies
 * the stored bytes before anything is recorded). Only the in-memory test store exists today, reached through the test-only upload route.
 */
export function EvidenceUpload({ bookingId, lines }: { bookingId: string; lines: Array<{ id: string; label: string }> }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ kind: "idle" });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = input.current?.files?.[0];
    if (!file || !(ALLOWED as readonly string[]).includes(file.type) || file.size <= 0 || file.size > MAX_BYTES) return setState({ kind: "error", message: "Choose a JPEG or PNG photo of up to 10 MB." });
    const captured = String(form.get("capturedAt") ?? "");
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(captured)) return setState({ kind: "error", message: "Enter when the photo was taken." });
    if (form.get("rights") !== "on") return setState({ kind: "error", message: "Confirm the photo may be kept and shows no identifiable bystanders without rights." });
    const bookingLineId = String(form.get("bookingLineId") ?? "");
    try {
      setState({ kind: "pending", step: "Requesting upload permission" });
      const token = await post(`/api/v1/admin/bookings/${bookingId}/evidence/upload-token`, { bookingLineId, mime: file.type, sizeBytes: file.size });
      const issued = token.body.data as { assetId: string; storageKey: string; token: string } | undefined;
      if (token.status !== 201 || !issued) return setState({ kind: "error", message: token.status === 429 ? "Too many attempts. Wait a few minutes." : (token.body.error?.message ?? "This photo cannot be uploaded.") });
      setState({ kind: "pending", step: "Uploading" });
      const put = await fetch(`/api/v1/admin/evidence-assets/${issued.assetId}/test-upload?key=${encodeURIComponent(issued.storageKey)}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${issued.token}`, "Content-Type": file.type },
        body: file,
        cache: "no-store",
      });
      if (put.status !== 204) return setState({ kind: "error", message: "The upload did not finish. Try again." });
      setState({ kind: "pending", step: "Checking the photo" });
      const done = await post(`/api/v1/admin/bookings/${bookingId}/evidence`, {
        assetId: issued.assetId,
        bookingLineId,
        kind: String(form.get("kind") ?? ""),
        capturedAt: `${captured}:00Z`,
        locationVerificationMethod: String(form.get("method") ?? ""),
        rightsAcknowledged: true,
      });
      if (done.status !== 201) return setState({ kind: "error", message: done.body.error?.message ?? "The photo did not pass checks." });
      if (input.current) input.current.value = "";
      setState({ kind: "success" });
      router.refresh();
    } catch {
      setState({ kind: "error", message: "Something went wrong. Check your connection and try again." });
    }
  }

  const busy = state.kind === "pending";
  return (
    <form onSubmit={submit} aria-label="Record wall evidence" className="grid max-w-3xl gap-4 sm:grid-cols-2" noValidate>
      <div className="min-w-0">
        <label htmlFor="ev-line" className={labelClass}>Wall line</label>
        <select id="ev-line" name="bookingLineId" className={inputClass} disabled={busy}>
          {lines.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
      </div>
      <div className="min-w-0">
        <label htmlFor="ev-kind" className={labelClass}>Kind</label>
        <select id="ev-kind" name="kind" className={inputClass} disabled={busy}>
          {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </div>
      <div className="min-w-0">
        <label htmlFor="ev-at" className={labelClass}>Photo taken at (Accra time)</label>
        <input id="ev-at" name="capturedAt" type="datetime-local" className={inputClass} disabled={busy} />
      </div>
      <div className="min-w-0">
        <label htmlFor="ev-method" className={labelClass}>How the location was verified</label>
        <select id="ev-method" name="method" className={inputClass} disabled={busy}>
          {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
      </div>
      <div className="min-w-0 sm:col-span-2">
        <label htmlFor="ev-file" className={labelClass}>Photo (JPEG or PNG, up to 10 MB)</label>
        <input id="ev-file" ref={input} type="file" accept="image/jpeg,image/png" className={inputClass} disabled={busy} />
      </div>
      <div className="min-w-0 sm:col-span-2">
        <label htmlFor="ev-rights" className="flex items-start gap-2">
          <input id="ev-rights" name="rights" type="checkbox" className="mt-1 h-5 w-5" disabled={busy} />
          <span>I confirm the photo may be kept and shows no identifiable bystanders, or I hold the right to keep it.</span>
        </label>
      </div>
      <div className="sm:col-span-2">
        <button type="submit" className={primaryButtonClass} disabled={busy} aria-busy={busy}>{busy ? "Uploading" : "Record evidence"}</button>
        <div aria-live="polite" data-testid="evidence-upload-state" className="mt-2">
          {state.kind === "pending" ? <p>{state.step}…</p> : null}
          {state.kind === "success" ? <p className="font-semibold">Evidence recorded. It now waits for review.</p> : null}
          {state.kind === "error" ? <p role="alert" className="font-semibold">{state.message}</p> : null}
        </div>
      </div>
    </form>
  );
}
