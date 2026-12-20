import { decodeCatalogCursor } from "@/lib/catalog";

type Raw = Record<string, string | string[] | undefined>;

export type CatalogFilters = {
  format?: "WALL" | "SCREEN";
  area?: string;
  cursor?: string;
  /** Names of parameters that were present but not valid. They are ignored, never passed to a query. */
  rejected: Array<"format" | "area" | "cursor">;
};

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** Parses /locations query parameters. Anything unrecognised is dropped, so filters cannot widen or break a query. */
export function parseCatalogFilters(raw: Raw): CatalogFilters {
  const out: CatalogFilters = { rejected: [] };
  const format = one(raw.format)?.trim();
  if (format) {
    const upper = format.toUpperCase();
    if (upper === "WALL" || upper === "SCREEN") out.format = upper;
    else out.rejected.push("format");
  }
  const area = one(raw.area)?.trim();
  if (area) {
    if (area.length <= 80 && !/[\u0000-\u001f\u007f]/.test(area)) out.area = area;
    else out.rejected.push("area");
  }
  const cursor = one(raw.cursor)?.trim();
  if (cursor) {
    if (decodeCatalogCursor(cursor) !== null) out.cursor = cursor;
    else out.rejected.push("cursor");
  }
  return out;
}

export function catalogHref(filters: Pick<CatalogFilters, "format" | "area">, cursor?: string): string {
  const params = new URLSearchParams();
  if (filters.format) params.set("format", filters.format.toLowerCase());
  if (filters.area) params.set("area", filters.area);
  if (cursor) params.set("cursor", cursor);
  const qs = params.toString();
  return qs ? `/locations?${qs}` : "/locations";
}
