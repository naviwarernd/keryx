import { randomUUID } from "node:crypto";
import { REQUIRED_REQUIREMENTS } from "../../../src/modules/catalog/constants";
import * as catalog from "../../../src/modules/catalog/service";
import type { TestDatabase } from "./database";
import { insertUnit } from "./release-b";

/**
 * A published, fully approved synthetic placement with sellable units, created through the real catalog service.
 * A wall gets WALL-1; a screen gets PAID-01..08 and two non-sellable HOST units. Approvals are valid through 2030-12-31.
 */
export async function createEligiblePlacement(
  database: TestDatabase,
  staffUserId: string,
  format: "WALL" | "SCREEN",
  deps: { now: Date; photoExists: () => Promise<boolean> },
  seq: number,
  withUnits = true,
): Promise<{ placementId: string; siteId: string }> {
  const db = database.db as never;
  const ctx = { userId: staffUserId };
  const s = await catalog.createSite(db, ctx, { internalName: "SYNTHETIC internal", publicTitle: "SYNTHETIC site", slug: `r-site-${seq}-${randomUUID().slice(0, 6)}`, typeContext: "SYNTHETIC context", area: "SYNTHETIC Area", city: "SYNTHETIC City" });
  const common = { publicSlug: `r-p-${seq}-${randomUUID().slice(0, 6)}`, publicTitle: "SYNTHETIC placement", photoAssetRef: "placements/synthetic.jpg" };
  const p = await catalog.createPlacement(
    db,
    ctx,
    s.id,
    format === "WALL"
      ? { ...common, format, widthMm: 3000, heightMm: 2000 }
      : { ...common, format, resolutionWidthPx: 1920, resolutionHeightPx: 1080, orientation: "LANDSCAPE", operatingHoursSpec: { summary: "SYNTHETIC hours" }, capacity: 8 },
  );
  for (const requirementType of REQUIRED_REQUIREMENTS) {
    await catalog.upsertReadiness(db, ctx, s.id, { requirementType, status: "VERIFIED", validUntil: "2030-12-31" }, undefined, deps);
  }
  await catalog.publishPlacement(db, ctx, p.id, { expectedVersion: p.version, reason: "Checked documents" }, undefined, deps);
  if (withUnits) {
    if (format === "WALL") await insertUnit(database.pool, p.id, "WALL-1");
    else {
      for (let i = 1; i <= 8; i++) await insertUnit(database.pool, p.id, `PAID-0${i}`);
      await insertUnit(database.pool, p.id, "HOST-01");
      await insertUnit(database.pool, p.id, "HOST-02");
    }
  }
  return { placementId: p.id, siteId: s.id };
}
