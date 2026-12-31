"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";

type Preview = {
  mode: "dry_run";
  rowsParsed: number;
  rowsAccepted: number;
  rowsDuplicate: number;
  rowsRejected: number;
  rejectCounts: Record<string, number>;
  rejectedSamples: Array<{ row: number; code: string }>;
  coverage: { start: string; end: string; gaps: number; devices: string[] };
  previewToken: string;
};
type Applied = { mode: "apply"; replayed: boolean; rowsParsed: number; rowsInserted: number; rowsDuplicate: number; rowsRejected: number; rejectCounts: Record<string, number>; coverageRows: number };
type ApiBody = { data?: Preview | Applied; error?: { code?: string; message?: string; fields?: Record<string, string> } };
type State = { kind: "idle" } | { kind: "pending"; mode: "dry_run" | "apply" } | { kind: "preview"; preview: Preview } | { kind: "applied"; result: Applied } | { kind: "error"; message: string; preview?: Preview };

const REASONS: Record<string, string> = {
  MALFORMED: "Malformed row (missing field, bad time or bad duration)",
  NON_COMPLETED_OUTCOME: "Outcome is not a completed play",
  CLOCK_SKEW: "Clock skew (future time, or completion before start)",
  UNKNOWN_DEVICE: "Unknown device (no active device mapping)",
  UNKNOWN_CAMPAIGN_OR_CREATIVE: "Unknown campaign or creative (no active creative mapping, or not approved yet)",
  OUT_OF_WINDOW: "Outside the booking dates, the declared coverage, or a declared gap",
  DUPLICATE: "Duplicate of an event already stored or earlier in the file",
};

const lines = (value: string): string[] => value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
const instant = (value: string): string => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00Z` : value);
const optional = (value: string): string | undefined => (value.trim() ? value.trim() : undefined);

const fieldHint = (fields: Record<string, string> | undefined): string =>
  fields
    ? ` ${Object.entries(fields)
        .slice(0, 6)
        .map(([k, v]) => `${k}: ${v}`)
        .join("; ")}`
    : "";

/**
 * Dry run, then apply, of one screen log export (ADR 0012). The text is sent to the import API as JSON; nothing is stored by a dry run. The
 * mapping tells Keryx which columns hold what, so no particular CMS is assumed. Any edit after a dry run clears the preview, because apply must
 * match the exact file, mapping and coverage that were previewed.
 */
export function DeliveryImport() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<State>({ kind: "idle" });

  function body(mode: "dry_run" | "apply", previewToken?: string): { ok: true; value: unknown } | { ok: false; message: string } {
    const f = new FormData(formRef.current ?? undefined);
    const get = (name: string) => String(f.get(name) ?? "");
    const content = get("content");
    if (!content.trim()) return { ok: false, message: "Paste the export or choose a file." };
    const start = get("covStart");
    const end = get("covEnd");
    if (!start || !end) return { ok: false, message: "Enter the coverage start and end declared by the vendor export." };
    const gaps = [];
    for (const line of lines(get("gaps"))) {
      const [from, to, ...note] = line.split(",").map((p) => p.trim());
      if (!from || !to) return { ok: false, message: "Write each gap as: from, to, note (ISO times, note optional)." };
      gaps.push({ from, to, ...(note.join(", ") ? { note: note.join(", ") } : {}) });
    }
    const completedAt = optional(get("colCompletedAt"));
    const duration = optional(get("colDuration"));
    const outcome = optional(get("colOutcome"));
    return {
      ok: true,
      value: {
        mode,
        format: get("format"),
        content,
        mapping: {
          sourceSystem: get("sourceSystem").trim(),
          columns: { eventId: get("colEventId").trim(), deviceRef: get("colDevice").trim(), creativeRef: get("colCreative").trim(), startedAt: get("colStartedAt").trim(), ...(completedAt ? { completedAt } : {}), ...(duration ? { duration } : {}), ...(outcome ? { outcome } : {}) },
          time: { format: get("timeFormat"), timezone: get("timezone").trim() },
          durationUnit: get("durationUnit"),
          completedValues: get("completedValues").split(",").map((v) => v.trim()).filter(Boolean),
          assumeAllCompleted: f.get("assumeAllCompleted") === "on",
        },
        coverage: { start: instant(start), end: instant(end), gaps, deviceRefs: lines(get("deviceRefs")) },
        ...(previewToken ? { previewToken } : {}),
      },
    };
  }

  async function run(mode: "dry_run" | "apply") {
    const previewed = state.kind === "preview" ? state.preview : state.kind === "error" ? state.preview : undefined;
    const token = mode === "apply" ? previewed?.previewToken : undefined;
    if (mode === "apply" && !token) return;
    const payload = body(mode, token);
    if (!payload.ok) return setState({ kind: "error", message: payload.message });
    setState({ kind: "pending", mode });
    try {
      const response = await fetch("/api/v1/admin/delivery/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload.value), cache: "no-store" });
      const json = (await response.json().catch(() => ({}))) as ApiBody;
      if (!response.ok || !json.data) {
        const why = response.status === 429 ? "Too many imports. Wait a minute." : response.status === 413 ? "The file is too large." : `${json.error?.message ?? "The import was not accepted."}${fieldHint(json.error?.fields)}`;
        return setState({ kind: "error", message: why, ...(mode === "apply" && previewed ? { preview: previewed } : {}) });
      }
      if (json.data.mode === "dry_run") setState({ kind: "preview", preview: json.data });
      else {
        setState({ kind: "applied", result: json.data });
        router.refresh();
      }
    } catch {
      setState({ kind: "error", message: "Something went wrong. Check your connection and try again." });
    }
  }

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !formRef.current) return;
    if (file.size > 2 * 1024 * 1024) return setState({ kind: "error", message: "That file is larger than 2 MiB." });
    const text = await file.text();
    const area = formRef.current.elements.namedItem("content") as HTMLTextAreaElement | null;
    if (area) area.value = text;
    const format = formRef.current.elements.namedItem("format") as HTMLSelectElement | null;
    if (format) format.value = /\.json$/i.test(file.name) ? "JSON" : "CSV";
    setState({ kind: "idle" });
  }

  const busy = state.kind === "pending";
  const clearPreview = () => setState((s) => (s.kind === "preview" || s.kind === "applied" || (s.kind === "error" && s.preview) ? { kind: "idle" } : s));
  const text = (id: string, name: string, label: string, placeholder?: string, wide = false) => (
    <div className={`min-w-0${wide ? " sm:col-span-2" : ""}`}>
      <label htmlFor={id} className={labelClass}>{label}</label>
      <input id={id} name={name} className={inputClass} placeholder={placeholder} autoComplete="off" disabled={busy} />
    </div>
  );

  return (
    <form ref={formRef} aria-label="Import a screen log" className="grid max-w-3xl gap-4 sm:grid-cols-2" onChange={clearPreview} onSubmit={(e) => e.preventDefault()} noValidate>
      {text("imp-source", "sourceSystem", "Source system name", "Name you give this export source")}
      <div className="min-w-0">
        <label htmlFor="imp-format" className={labelClass}>Format</label>
        <select id="imp-format" name="format" className={inputClass} disabled={busy}>
          <option value="CSV">CSV</option>
          <option value="JSON">JSON</option>
        </select>
      </div>
      <div className="min-w-0 sm:col-span-2">
        <label htmlFor="imp-file" className={labelClass}>Choose an export file (CSV or JSON, up to 2 MiB)</label>
        <input id="imp-file" type="file" accept=".csv,.json,text/csv,application/json" className={inputClass} onChange={onFile} disabled={busy} />
      </div>
      <div className="min-w-0 sm:col-span-2">
        <label htmlFor="imp-content" className={labelClass}>Export contents</label>
        <textarea id="imp-content" name="content" rows={6} className={`${inputClass} font-mono text-sm`} spellCheck={false} disabled={busy} />
      </div>

      <fieldset className="grid min-w-0 gap-4 sm:col-span-2 sm:grid-cols-2">
        <legend className="mb-2 text-lg font-bold">Column mapping</legend>
        {text("imp-c-event", "colEventId", "Event id column")}
        {text("imp-c-device", "colDevice", "Device column")}
        {text("imp-c-creative", "colCreative", "Creative or playlist column")}
        {text("imp-c-start", "colStartedAt", "Start time column")}
        {text("imp-c-end", "colCompletedAt", "Completion time column (optional)")}
        {text("imp-c-dur", "colDuration", "Duration column (optional)")}
        {text("imp-c-out", "colOutcome", "Outcome column (optional)")}
        {text("imp-completed", "completedValues", "Outcome values that mean completed (comma separated)")}
        <div className="min-w-0 sm:col-span-2">
          <label htmlFor="imp-assume" className="flex items-start gap-2">
            <input id="imp-assume" name="assumeAllCompleted" type="checkbox" className="mt-1 h-5 w-5" disabled={busy} />
            <span>There is no outcome column: this export lists completed plays only.</span>
          </label>
        </div>
      </fieldset>

      <fieldset className="grid min-w-0 gap-4 sm:col-span-2 sm:grid-cols-2">
        <legend className="mb-2 text-lg font-bold">Times</legend>
        <div className="min-w-0">
          <label htmlFor="imp-tfmt" className={labelClass}>Time format</label>
          <select id="imp-tfmt" name="timeFormat" className={inputClass} defaultValue="ISO8601" disabled={busy}>
            <option value="ISO8601">ISO 8601 (with or without offset)</option>
            <option value="LOCAL_DATETIME">Local date and time (no offset)</option>
            <option value="EPOCH_SECONDS">Epoch seconds</option>
            <option value="EPOCH_MILLIS">Epoch milliseconds</option>
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor="imp-tz" className={labelClass}>Time zone for local times</label>
          <input id="imp-tz" name="timezone" className={inputClass} defaultValue="UTC" autoComplete="off" disabled={busy} />
        </div>
        <div className="min-w-0">
          <label htmlFor="imp-unit" className={labelClass}>Duration unit</label>
          <select id="imp-unit" name="durationUnit" className={inputClass} defaultValue="SECONDS" disabled={busy}>
            <option value="SECONDS">Seconds</option>
            <option value="MILLISECONDS">Milliseconds</option>
          </select>
        </div>
      </fieldset>

      <fieldset className="grid min-w-0 gap-4 sm:col-span-2 sm:grid-cols-2">
        <legend className="mb-2 text-lg font-bold">Declared coverage</legend>
        <p className="text-sm sm:col-span-2">Enter the period the vendor export says it covers (Accra time). Covered time with no events counts as zero plays unless you list it as a known gap. Keryx never fills gaps or infers coverage from the events.</p>
        <div className="min-w-0">
          <label htmlFor="imp-cs" className={labelClass}>Coverage starts</label>
          <input id="imp-cs" name="covStart" type="datetime-local" className={inputClass} disabled={busy} />
        </div>
        <div className="min-w-0">
          <label htmlFor="imp-ce" className={labelClass}>Coverage ends</label>
          <input id="imp-ce" name="covEnd" type="datetime-local" className={inputClass} disabled={busy} />
        </div>
        <div className="min-w-0">
          <label htmlFor="imp-devs" className={labelClass}>Devices covered (one per line, optional)</label>
          <textarea id="imp-devs" name="deviceRefs" rows={3} className={inputClass} disabled={busy} />
        </div>
        <div className="min-w-0">
          <label htmlFor="imp-gaps" className={labelClass}>Known gaps (one per line: from, to, note)</label>
          <textarea id="imp-gaps" name="gaps" rows={3} className={inputClass} placeholder="2031-01-02T10:00:00Z, 2031-01-02T11:00:00Z, vendor outage" disabled={busy} />
        </div>
      </fieldset>

      <div className="flex flex-wrap gap-3 sm:col-span-2">
        <button type="button" className={secondaryButtonClass} onClick={() => run("dry_run")} disabled={busy} aria-busy={busy && state.mode === "dry_run"}>Dry run (writes nothing)</button>
        <button type="button" className={primaryButtonClass} onClick={() => run("apply")} disabled={busy || !(state.kind === "preview" || (state.kind === "error" && state.preview))} aria-busy={busy && state.mode === "apply"}>Apply import</button>
      </div>

      <div className="sm:col-span-2" aria-live="polite" data-testid="import-state">
        {state.kind === "pending" ? <p>{state.mode === "dry_run" ? "Checking the file" : "Applying the import"}…</p> : null}
        {state.kind === "error" ? <p role="alert" className="font-semibold" data-testid="import-error">{state.message}</p> : null}
        {state.kind === "error" && state.preview ? <PreviewView preview={state.preview} /> : null}
        {state.kind === "preview" ? <PreviewView preview={state.preview} /> : null}
        {state.kind === "applied" ? (
          <div data-testid="import-applied" className="rounded-lg border-2 border-teal bg-white p-3">
            <p className="font-semibold">{state.result.replayed ? "This exact import was already applied. Nothing changed." : "Import applied."}</p>
            <p>{state.result.rowsInserted} events stored, {state.result.rowsDuplicate} duplicates, {state.result.rowsRejected} rejected, {state.result.rowsParsed} rows read.</p>
          </div>
        ) : null}
      </div>
    </form>
  );
}

function PreviewView({ preview }: { preview: Preview }) {
  const counts = Object.entries(preview.rejectCounts);
  return (
    <div data-testid="import-preview" className="space-y-2 rounded-lg border-2 border-midnight bg-white p-3">
      <p className="font-semibold">Dry run: nothing was stored.</p>
      <p data-testid="import-preview-counts">
        {preview.rowsParsed} rows read: {preview.rowsAccepted} would be stored, {preview.rowsDuplicate} duplicates, {preview.rowsRejected} rejected.
      </p>
      {counts.length ? (
        <ul className="list-disc pl-5" data-testid="import-reject-reasons">
          {counts.map(([code, n]) => (
            <li key={code}><span className="font-semibold">{code}</span> ({n}): {REASONS[code] ?? code}</li>
          ))}
        </ul>
      ) : null}
      {preview.rejectedSamples.length ? (
        <p className="break-words text-sm" data-testid="import-reject-rows">Rejected rows: {preview.rejectedSamples.map((s) => `row ${s.row} ${s.code}`).join(", ")}.</p>
      ) : null}
      <p className="text-sm">Declared coverage {preview.coverage.start} to {preview.coverage.end}, {preview.coverage.gaps} known gap(s). Review, then apply.</p>
    </div>
  );
}
