import { evaluatePublishReadiness, type MissingItem, type PlacementSpecs, type ReadinessSnapshot, type SiteSummary } from "@/modules/catalog/readiness";

export type CommitmentGateInput = {
  site: SiteSummary & { publishedAt: Date | null };
  placement: PlacementSpecs & { state: "DRAFT" | "READY" | "PAUSED" | "ARCHIVED"; publishedAt: Date | null; readinessVerifiedAt: Date | null; readinessValidUntil: Date | null };
  placementId: string;
  records: ReadinessSnapshot[];
  now: Date;
};

/**
 * Pure fail-closed gate for new inventory and for later commitments. It applies the public catalog rules
 * (site and placement READY and published, cached expiry in the future) and then the A publish gate
 * (`evaluatePublishReadiness`: every required approval verified and unexpired, or not required with a
 * reason). Anything unknown, expired, revoked, paused or archived is a missing item. The photo file is not
 * a rights question, so it is treated as present here.
 */
export function evaluateCommitmentGate(input: CommitmentGateInput): MissingItem[] {
  const { site, placement, now } = input;
  const missing: MissingItem[] = [];
  if (site.state !== "READY" || !site.publishedAt) missing.push({ code: "site", message: `The site is ${site.state === "READY" ? "not published" : site.state.toLowerCase()}` });
  if (placement.state !== "READY" || !placement.publishedAt || !placement.readinessVerifiedAt) {
    missing.push({ code: "placement", message: `The placement is ${placement.state === "READY" ? "not published" : placement.state.toLowerCase()}` });
  }
  if (placement.readinessValidUntil && placement.readinessValidUntil.getTime() <= now.getTime()) {
    missing.push({ code: "readiness.expiry", message: "An approval for this placement has expired" });
  }
  const evaluation = evaluatePublishReadiness({ site, placement, placementId: input.placementId, records: input.records, photoExists: true, now });
  for (const item of evaluation.missing) {
    if (item.code === "photo" && placement.photoAssetRef === null) continue;
    missing.push(item);
  }
  return dedupe(missing);
}

function dedupe(items: MissingItem[]): MissingItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = `${i.code}|${i.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export const isEligible = (input: CommitmentGateInput): boolean => evaluateCommitmentGate(input).length === 0;
