import type { READINESS_REQUIREMENTS } from "@/db/schema/catalog";
import { REQUIRED_REQUIREMENTS } from "./constants";
import { isExpired } from "./dates";
import { formatIssues } from "./schema";

type Requirement = (typeof READINESS_REQUIREMENTS)[number];

export type ReadinessSnapshot = {
  placementId: string | null;
  requirementType: Requirement;
  status: "PENDING" | "VERIFIED" | "NOT_REQUIRED" | "EXPIRED" | "REVOKED";
  validUntil: Date | null;
  noExpiry: boolean;
  notRequiredReason: string | null;
};

export type PlacementSpecs = {
  format: "WALL" | "SCREEN";
  publicSlug: string;
  publicTitle: string;
  photoAssetRef: string | null;
  widthMm: number | null;
  heightMm: number | null;
  resolutionWidthPx: number | null;
  resolutionHeightPx: number | null;
  orientation: string | null;
  operatingHoursSpec: unknown;
  capacity: number;
};

export type SiteSummary = { publicTitle: string; area: string; city: string; state: "DRAFT" | "READY" | "PAUSED" | "ARCHIVED" };

/** A typed, client-safe reason a publish is blocked. `code` is the stable key, `message` is for staff. */
export type MissingItem = { code: string; message: string };

export type Evaluation = {
  missing: MissingItem[];
  /** Earliest expiry among approvals that currently carry the placement. Null when none expires. */
  validUntil: Date | null;
};

/** One record satisfies a requirement when VERIFIED and unexpired, or NOT_REQUIRED with a recorded reason. */
function satisfies(r: ReadinessSnapshot, now: Date): boolean {
  if (r.status === "NOT_REQUIRED") return !!r.notRequiredReason?.trim();
  if (r.status === "VERIFIED") return r.noExpiry || (r.validUntil !== null && !isExpired(r.validUntil, now));
  return false;
}

export function missingSpecs(p: PlacementSpecs): MissingItem[] {
  const out: MissingItem[] = [];
  if (!p.publicTitle.trim()) out.push({ code: "title", message: "Add a public title" });
  if (p.format === "WALL") {
    if (!p.widthMm || !p.heightMm) out.push({ code: "specs", message: "Add wall width and height in millimetres" });
  } else {
    if (!p.resolutionWidthPx || !p.resolutionHeightPx) out.push({ code: "specs", message: "Add the screen resolution in pixels" });
    else if (!p.orientation) out.push({ code: "specs", message: "Add the screen orientation" });
    else if (!p.operatingHoursSpec) out.push({ code: "specs", message: "Add the operating hours" });
    if (p.capacity < 1) out.push({ code: "capacity", message: "Enter the approved number of screens" });
  }
  for (const [path, message] of formatIssues({ ...p, format: p.format })) out.push({ code: path, message });
  return out;
}

/**
 * Pure publish gate. Every unmet condition becomes a missing item; nothing is defaulted. Site-level
 * records apply to all of a site's placements, and a placement-level record for the same requirement
 * takes precedence.
 */
export function evaluatePublishReadiness(input: {
  site: SiteSummary;
  placement: PlacementSpecs;
  placementId: string;
  records: ReadinessSnapshot[];
  photoExists: boolean;
  now: Date;
}): Evaluation {
  const { site, placement, records, now } = input;
  const missing: MissingItem[] = [];

  if (site.state === "PAUSED" || site.state === "ARCHIVED") missing.push({ code: "site", message: `The site is ${site.state.toLowerCase()}` });
  if (!site.publicTitle.trim() || !site.area.trim() || !site.city.trim()) missing.push({ code: "site", message: "The site needs a public title, area and city" });

  missing.push(...missingSpecs(placement));
  if (!placement.photoAssetRef) missing.push({ code: "photo", message: "Add a photo" });
  else if (!input.photoExists) missing.push({ code: "photo", message: "The photo file was not found" });

  const expiries: Date[] = [];
  const note = (r: ReadinessSnapshot) => {
    if (r.status === "VERIFIED" && !r.noExpiry && r.validUntil) expiries.push(r.validUntil);
  };
  for (const type of REQUIRED_REQUIREMENTS) {
    const ofType = records.filter((r) => r.requirementType === type);
    const own = ofType.find((r) => r.placementId === input.placementId);
    const siteLevel = ofType.find((r) => r.placementId === null);
    const used = own ?? siteLevel;
    if (!used) {
      missing.push({ code: `readiness.${type}`, message: `${type} has not been recorded` });
    } else if (!satisfies(used, now)) {
      const why = used.status === "VERIFIED" ? "has expired" : used.status === "NOT_REQUIRED" ? "needs a reason" : `is ${used.status.toLowerCase()}`;
      missing.push({ code: `readiness.${type}`, message: `${type} ${why}` });
    } else {
      note(used);
    }
  }
  // Any other open record (for example OTHER, MEDIA_ASSET) that is still pending blocks publication.
  for (const r of records) {
    if ((REQUIRED_REQUIREMENTS as readonly string[]).includes(r.requirementType)) continue;
    if (r.placementId !== null && r.placementId !== input.placementId) continue;
    if (!satisfies(r, now)) missing.push({ code: `readiness.${r.requirementType}`, message: `${r.requirementType} is not complete` });
    else note(r);
  }
  const validUntil = expiries.length ? new Date(Math.min(...expiries.map((d) => d.getTime()))) : null;
  return { missing, validUntil };
}
