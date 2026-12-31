"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

const ALLOWED = ["image/jpeg", "image/png"] as const;
const MAX_BYTES = 10 * 1024 * 1024;

type State = { kind: "idle" } | { kind: "pending"; step: string } | { kind: "success"; status: string } | { kind: "rejected"; message: string } | { kind: "error"; message: string };

type ApiBody = { data?: Record<string, unknown>; error?: { code?: string; message?: string } };

/** Pre-checks only improve the message: the server re-checks type, size, content and rights on every upload. */
export function precheck(file: { type: string; size: number } | undefined): string | null {
  if (!file) return "Choose a JPEG or PNG image.";
  if (!(ALLOWED as readonly string[]).includes(file.type)) return "Only JPEG and PNG images are accepted.";
  if (file.size <= 0) return "That file is empty.";
  if (file.size > MAX_BYTES) return "That file is larger than 10 MB.";
  return null;
}

const post = async (url: string, body: unknown): Promise<{ status: number; body: ApiBody }> => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as ApiBody };
};

/**
 * Creative upload for an advertiser admin. Three steps against the private-storage port (ADR 0010):
 *  1. POST upload-token: the server issues a short-lived token scoped to one asset, type and size.
 *  2. PUT the bytes straight to the private store with that token. Today only the in-memory test adapter exists, which is reached through
 *     /api/v1/portal/assets/<id>/test-upload. A real store (for example Vercel Blob) will be given as its own upload target by the
 *     adapter and this step will send the file there; the app never proxies the bytes.
 *  3. POST complete: the server verifies the stored bytes (content, size, scan) and creates the version, which then waits for staff review.
 */
export function CreativeUpload({ bookingId, uploadsOpen }: { bookingId: string; uploadsOpen: boolean }) {
  if (!uploadsOpen) {
    return (
      <p data-testid="upload-disabled" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
        Uploads are not enabled yet.
      </p>
    );
  }
  return <UploadForm bookingId={bookingId} />;
}

function UploadForm({ bookingId }: { bookingId: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<State>({ kind: "idle" });
  const [rights, setRights] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const file = input.current?.files?.[0];
    const problem = precheck(file);
    if (problem || !file) return setState({ kind: "error", message: problem ?? "Choose a file." });
    if (!rights) return setState({ kind: "error", message: "Confirm you hold the rights to this creative." });
    try {
      setState({ kind: "pending", step: "Requesting upload permission" });
      const token = await post(`/api/v1/portal/bookings/${bookingId}/creative/upload-token`, { mime: file.type, sizeBytes: file.size, rightsAcknowledged: true });
      const issued = token.body.data as { assetId: string; storageKey: string; token: string } | undefined;
      if (token.status !== 201 || !issued) {
        if (token.status === 429) return setState({ kind: "error", message: "Too many attempts. Wait a few minutes and try again." });
        if (token.status === 503) return setState({ kind: "error", message: "Uploads are not enabled yet." });
        return setState({ kind: "rejected", message: token.body.error?.message ?? "This file cannot be uploaded." });
      }
      setState({ kind: "pending", step: "Uploading" });
      const put = await fetch(`/api/v1/portal/assets/${issued.assetId}/test-upload?key=${encodeURIComponent(issued.storageKey)}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${issued.token}`, "Content-Type": file.type },
        body: file,
        cache: "no-store",
      });
      if (put.status !== 204) return setState({ kind: "error", message: put.status === 413 ? "That file is too large." : "The upload did not finish. Try again." });
      setState({ kind: "pending", step: "Checking the file" });
      const done = await post(`/api/v1/portal/bookings/${bookingId}/creative/complete`, { assetId: issued.assetId, rightsAcknowledged: true });
      if (done.status !== 200) return setState({ kind: "rejected", message: done.body.error?.message ?? "The file did not pass checks. Upload a different image." });
      if (input.current) input.current.value = "";
      setRights(false);
      setState({ kind: "success", status: String(done.body.data?.status ?? "IN_REVIEW") });
      router.refresh();
    } catch {
      setState({ kind: "error", message: "Something went wrong. Check your connection and try again." });
    }
  }

  const busy = state.kind === "pending";
  return (
    <form onSubmit={submit} aria-label="Upload a creative" className="space-y-3" noValidate>
      <div>
        <label htmlFor="creative-file" className="mb-1 block text-sm font-semibold">Creative image (JPEG or PNG, up to 10 MB)</label>
        <input
          id="creative-file"
          ref={input}
          type="file"
          accept="image/jpeg,image/png"
          disabled={busy}
          aria-describedby="creative-hint"
          className="touch-target block w-full rounded-md border-2 border-midnight/50 bg-white px-3 py-2 text-midnight"
        />
        <p id="creative-hint" className="mt-1 text-sm">Every upload is checked and reviewed by Keryx before it can be used.</p>
      </div>
      <div className="flex items-start gap-2">
        <input id="creative-rights" type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} disabled={busy} className="mt-1 h-5 w-5" />
        <label htmlFor="creative-rights">I confirm I hold the rights to use this creative.</label>
      </div>
      <button
        type="submit"
        disabled={busy}
        aria-busy={busy}
        className="touch-target inline-flex items-center justify-center rounded-md border-2 border-teal bg-teal px-5 py-2 font-semibold text-white transition-colors hover:border-midnight hover:bg-midnight disabled:opacity-70"
      >
        {busy ? "Uploading" : "Upload creative"}
      </button>
      <div aria-live="polite" data-testid="upload-state">
        {state.kind === "pending" ? <p>{state.step}…</p> : null}
        {state.kind === "success" ? <p className="font-semibold">Uploaded. Your creative is now {state.status === "IN_REVIEW" ? "in review" : "being checked"}.</p> : null}
        {state.kind === "rejected" ? <p role="alert" className="font-semibold">Not accepted: {state.message}</p> : null}
        {state.kind === "error" ? <p role="alert" className="font-semibold">{state.message}</p> : null}
      </div>
    </form>
  );
}
