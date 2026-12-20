import { EXPORT_MAX_ROWS } from "./query";

/** Text for the admin leads page when a CSV export would drop leads, or null when it holds every match. */
export function exportTruncationNotice(matching: number, cap: number = EXPORT_MAX_ROWS): string | null {
  if (matching <= cap) return null;
  return `${matching} leads match these filters, but a CSV export includes only the newest ${cap}. Narrow the filters (for example by type, state or search) to export the rest.`;
}
