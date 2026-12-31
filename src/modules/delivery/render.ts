import type { Metric, PortalReportDto, ReportMetrics, WallSummary } from "./types";

/**
 * Self-contained downloads of a published report (Release B9): printable HTML and CSV. No PDF dependency, no script, no external resource.
 * Every value is escaped for its context. CSV cells that a spreadsheet could read as a formula are neutralized with a leading apostrophe.
 */

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (value: unknown): string => String(value ?? "").replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);

/** OWASP CSV injection guidance: prefix cells starting with = + - @ tab or CR, then quote. Always quoted so commas and newlines stay inside the cell. */
export function csvCell(value: unknown): string {
  let s = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const SCREEN_LABELS: Array<[keyof Omit<ReportMetrics, "operatingBasis">, string]> = [
  ["scheduledPlays", "Scheduled plays (plan)"],
  ["contractedSeconds", "Contracted operating seconds"],
  ["completedPlays", "Completed plays (device log)"],
  ["coverageRatio", "Log coverage"],
  ["downtimeSeconds", "Documented downtime (seconds)"],
  ["unknownSeconds", "Unknown time (seconds)"],
  ["uptime", "Uptime"],
  ["deliveryRate", "Delivery rate"],
  ["vendorAggregatePlays", "Vendor aggregate plays"],
];

const STATUS_LABEL: Record<Metric["status"], string> = { KNOWN: "Known", PARTIAL: "Partial", UNAVAILABLE: "Unavailable" };

/** What a figure reads as to a person. Missing is never shown as 0. */
export function displayValue(label: string, m: Metric): string {
  if (m.value === null) return label.startsWith("Completed plays") ? "Delivery count unavailable" : label.startsWith("Log coverage") ? "No log data" : "Unavailable";
  if (m.unit === "ratio") return `${Math.round(m.value * 10_000) / 100}%`;
  return `${m.value.toLocaleString("en-GB")} ${m.unit}`;
}

export function reportRows(r: Pick<PortalReportDto, "snapshot">): Array<{ section: string; label: string; status: string; value: string; basis: string }> {
  const rows: Array<{ section: string; label: string; status: string; value: string; basis: string }> = [];
  const screen = r.snapshot.screen;
  if (screen) for (const [key, label] of SCREEN_LABELS) rows.push({ section: "Screen", label, status: STATUS_LABEL[screen[key].status], value: displayValue(label, screen[key]), basis: screen[key].basis });
  const wall: WallSummary | null = r.snapshot.wall;
  if (wall) {
    rows.push({ section: "Wall", label: "Posted on", status: wall.postedOn ? "Known" : "Unavailable", value: wall.postedOn ?? "No accepted posting evidence", basis: "Date of the earliest accepted posting photo." });
    rows.push({ section: "Wall", label: "Inspection dates", status: wall.inspectionDates.length ? "Known" : "Unavailable", value: wall.inspectionDates.join(" ") || "No accepted inspection evidence", basis: "Dates of accepted inspection photos." });
    rows.push({ section: "Wall", label: "Removed on", status: wall.removedOn ? "Known" : "Unavailable", value: wall.removedOn ?? "No accepted removal evidence", basis: "Date of the latest accepted removal photo." });
    rows.push({ section: "Wall", label: "Days covered", status: STATUS_LABEL[wall.daysCovered.status], value: displayValue("Days covered", wall.daysCovered), basis: wall.daysCovered.basis });
    rows.push({ section: "Wall", label: "Incidents", status: "Known", value: String(wall.incidents.length), basis: "Incidents recorded for the placement that touch this period." });
  }
  return rows;
}

const NOTE = "Plays are completed device-log events. This report does not measure viewers, impressions, reach or sales.";

export function renderReportCsv(r: PortalReportDto, bookingReference: string): string {
  const head = ["booking", "revision", "period_start", "period_end", "published_at", "section", "figure", "status", "value", "basis"].map(csvCell).join(",");
  const lines = reportRows(r).map((row) => [bookingReference, r.revision, r.periodStart, r.periodEnd, r.publishedAt, row.section, row.label, row.status, row.value, row.basis].map(csvCell).join(","));
  lines.push([bookingReference, r.revision, r.periodStart, r.periodEnd, r.publishedAt, "Note", "Scope", "Known", NOTE, ""].map(csvCell).join(","));
  return `${[head, ...lines].join("\r\n")}\r\n`;
}

export function renderReportHtml(r: PortalReportDto, bookingReference: string): string {
  const rows = reportRows(r)
    .map((row) => `<tr><th scope="row">${escapeHtml(row.section)}: ${escapeHtml(row.label)}</th><td>${escapeHtml(row.status)}</td><td>${escapeHtml(row.value)}</td><td>${escapeHtml(row.basis)}</td></tr>`)
    .join("");
  const notes = r.snapshot.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Delivery report ${escapeHtml(bookingReference)} revision ${escapeHtml(r.revision)}</title><style>body{font:14px/1.5 system-ui,sans-serif;margin:2rem;color:#111}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:.4rem .6rem;text-align:left;vertical-align:top}th{background:#f3f3f3}@media print{body{margin:0}}</style></head><body><h1>Delivery report ${escapeHtml(bookingReference)}</h1><p>Revision ${escapeHtml(r.revision)}. Period ${escapeHtml(r.periodStart)} to ${escapeHtml(r.periodEnd)} (end date not included). Published ${escapeHtml(r.publishedAt)}.</p><table><thead><tr><th scope="col">Figure</th><th scope="col">Status</th><th scope="col">Value</th><th scope="col">Basis</th></tr></thead><tbody>${rows}</tbody></table><h2>Notes</h2><ul><li>${escapeHtml(NOTE)}</li>${notes}</ul></body></html>`;
}
