import { z } from "zod";
import { LEAD_STATES, LEAD_TYPES } from "./constants";

export const DEFAULT_PAGE_SIZE = 25;
export const MIN_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const MAX_SEARCH_LENGTH = 100;
export const EXPORT_MAX_ROWS = 1000;

const TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID.test(value);

/** Opaque keyset cursor over (created_at, id). The timestamp keeps microsecond precision as text. */
export type Cursor = { ts: string; id: string };

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.ts, cursor.id]), "utf8").toString("base64url");
}

export function decodeCursor(value: string): Cursor | null {
  if (value.length > 200) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [ts, id] = parsed as unknown[];
    if (typeof ts !== "string" || typeof id !== "string" || !TS.test(ts) || !UUID.test(id)) return null;
    return { ts, id: id.toLowerCase() };
  } catch {
    return null;
  }
}

/** Escapes LIKE wildcards so user text matches literally. Use with ESCAPE '\'. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
const blankToUndefined = (v: unknown) => {
  const x = first(v);
  return typeof x === "string" && x.trim() === "" ? undefined : x;
};

export const leadFilterSchema = z.object({
  type: z.preprocess(blankToUndefined, z.enum(LEAD_TYPES).optional()),
  state: z.preprocess(blankToUndefined, z.enum(LEAD_STATES).optional()),
  /** Inbox shortcut: only leads still in NEW. Conflicts with a different explicit state. */
  unreadNew: z.preprocess((v) => {
    const x = blankToUndefined(v);
    return x === "true" || x === "1" ? true : x === "false" || x === "0" ? false : x;
  }, z.boolean().optional()),
  q: z.preprocess(
    (v) => {
      const x = blankToUndefined(v);
      return typeof x === "string" ? x.trim() : x;
    },
    z.string().min(1).max(MAX_SEARCH_LENGTH).optional(),
  ),
  /** "me", "unassigned" or a staff user id. */
  assigned: z.preprocess(blankToUndefined, z.string().min(1).max(100).optional()),
});

export const leadListQuerySchema = leadFilterSchema.extend({
  cursor: z.preprocess(blankToUndefined, z.string().max(200).optional()),
  limit: z.preprocess((v) => {
    const x = blankToUndefined(v);
    if (x === undefined) return undefined;
    return typeof x === "string" && /^\d{1,6}$/.test(x) ? Number(x) : x;
  }, z.number().int().optional()),
});

export type LeadFilters = z.infer<typeof leadFilterSchema>;
export type LeadListQuery = { filters: LeadFilters; cursor: Cursor | null; limit: number };

export type ParsedQuery<T> = { ok: true; data: T } | { ok: false; fields: Record<string, string> };

const fieldErrors = (error: z.ZodError): Record<string, string> => {
  const fields: Record<string, string> = {};
  for (const issue of error.issues) fields[String(issue.path[0] ?? "query")] ??= "Invalid value";
  return fields;
};

function readParams(source: URLSearchParams | Record<string, unknown>): Record<string, unknown> {
  if (source instanceof URLSearchParams) {
    const out: Record<string, unknown> = {};
    for (const key of ["type", "state", "unreadNew", "q", "search", "assigned", "cursor", "limit"]) {
      const v = source.get(key);
      if (v !== null) out[key] = v;
    }
    return out;
  }
  return { ...source };
}

/** Clamps the page size to 25..100 (default 25). */
export function clampLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, limit));
}

export function parseFilters(source: URLSearchParams | Record<string, unknown>): ParsedQuery<LeadFilters> {
  const raw = readParams(source);
  const result = leadFilterSchema.safeParse({ ...raw, q: raw.q ?? raw.search });
  if (!result.success) return { ok: false, fields: fieldErrors(result.error) };
  const data = result.data;
  if (data.unreadNew && data.state && data.state !== "NEW") return { ok: false, fields: { state: "Conflicts with unreadNew" } };
  return { ok: true, data };
}

export function parseLeadListQuery(source: URLSearchParams | Record<string, unknown>): ParsedQuery<LeadListQuery> {
  const raw = readParams(source);
  const result = leadListQuerySchema.safeParse({ ...raw, q: raw.q ?? raw.search });
  if (!result.success) return { ok: false, fields: fieldErrors(result.error) };
  const { cursor, limit, ...filters } = result.data;
  if (filters.unreadNew && filters.state && filters.state !== "NEW") return { ok: false, fields: { state: "Conflicts with unreadNew" } };
  let decoded: Cursor | null = null;
  if (cursor !== undefined) {
    decoded = decodeCursor(cursor);
    if (!decoded) return { ok: false, fields: { cursor: "Invalid cursor" } };
  }
  return { ok: true, data: { filters, cursor: decoded, limit: clampLimit(limit) } };
}
