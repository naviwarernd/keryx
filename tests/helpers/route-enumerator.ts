import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * Programmatic enumeration of the Release B surface from the app directory. Shared by the vitest coverage test, the
 * integration authorization matrix and the Playwright flag-off matrix, so a route cannot be added without showing up here.
 *
 * Release B = everything under src/app/api/v1/admin, src/app/api/v1/portal, src/app/api/cron, src/app/(portal) and src/app/admin,
 * EXCEPT the explicit Release A allowlist below. A new route is therefore Release B by default and must be added to the
 * registry (tests/helpers/release-b-registry.ts) or, if it truly belongs to Release A, to the allowlist (visible in review).
 */

export const APP_DIR = join(process.cwd(), "src", "app");

export const RELEASE_B_ROOTS = ["api/v1/admin", "api/v1/portal", "api/cron", "(portal)", "admin"] as const;

/** Release A routes, pages and actions that live under a Release B root. Not flag gated. */
export const RELEASE_A_ALLOWLIST: readonly string[] = [
  "api/cron/outbox",
  "api/v1/admin/leads/route.ts",
  "api/v1/admin/leads/export",
  "api/v1/admin/leads/[id]/route.ts",
  "api/v1/admin/leads/[id]/notes",
  "api/v1/admin/outbox",
  "api/v1/admin/settings",
  "api/v1/admin/sites/route.ts",
  "api/v1/admin/sites/[id]/route.ts",
  "api/v1/admin/sites/[id]/placements",
  "api/v1/admin/sites/[id]/readiness",
  "api/v1/admin/placements/[id]/route.ts",
  "api/v1/admin/placements/[id]/publish",
  "api/v1/admin/placements/[id]/unpublish",
  "admin/leads",
  "admin/locations",
  "admin/outbox",
  "admin/settings",
  "admin/page.tsx",
];

export type RouteKind = "api" | "page" | "actions";
export interface RouteEntry {
  kind: RouteKind;
  /** Path relative to src/app using forward slashes, including the file name. */
  file: string;
  /** api: route directory (for example api/v1/admin/quotes/[id]/hold). page: URL path with route groups removed. actions: directory. */
  route: string;
  /** api: HTTP methods exported. actions: exported server action names. page: ["GET"]. */
  members: string[];
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

const METHOD = /export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b|export\s+const\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
const ACTION = /export\s+async\s+function\s+(\w+)/g;

function isAllowlisted(file: string): boolean {
  return RELEASE_A_ALLOWLIST.some((entry) => (/\.tsx?$/.test(entry) ? file === entry : file === entry || file.startsWith(`${entry}/`)));
}

function pageUrl(file: string): string {
  const segments = file.replace(/\/page\.tsx$/, "").split("/").filter((s) => !(s.startsWith("(") && s.endsWith(")")));
  return `/${segments.join("/")}`;
}

/** Every Release B route handler, page and server-actions file. */
export function enumerateReleaseB(): RouteEntry[] {
  const out: RouteEntry[] = [];
  for (const path of walk(APP_DIR)) {
    const file = relative(APP_DIR, path).split(sep).join("/");
    if (!RELEASE_B_ROOTS.some((root) => file === root || file.startsWith(`${root}/`))) continue;
    if (isAllowlisted(file)) continue;
    const name = file.split("/").pop()!;
    const source = readFileSync(path, "utf8");
    if (name === "route.ts") {
      const methods = [...source.matchAll(METHOD)].map((m) => (m[1] ?? m[2])!);
      out.push({ kind: "api", file, route: file.replace(/\/route\.ts$/, ""), members: methods.sort() });
    } else if (name === "page.tsx") {
      out.push({ kind: "page", file, route: pageUrl(file), members: ["GET"] });
    } else if (name === "actions.ts") {
      const actions = [...source.matchAll(ACTION)].map((m) => m[1]!);
      out.push({ kind: "actions", file, route: file.replace(/\/actions\.ts$/, ""), members: actions.sort() });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Flat keys: "POST api/v1/admin/quotes/[id]/hold", "PAGE /admin/quotes/[id]", "ACTION admin/quotes#holdQuoteAction". */
export function enumerateKeys(): string[] {
  const keys: string[] = [];
  for (const entry of enumerateReleaseB()) {
    if (entry.kind === "api") for (const m of entry.members) keys.push(`${m} ${entry.route}`);
    else if (entry.kind === "page") keys.push(`PAGE ${entry.route}`);
    else for (const a of entry.members) keys.push(`ACTION ${entry.route}#${a}`);
  }
  return keys.sort();
}

/** Replaces [param] segments with a concrete value. */
export function fillParams(route: string, value: string): string {
  return route.replace(/\[(?:\.\.\.)?\w+\]/g, value);
}
