import "server-only";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { getDb, type DbExecutor } from "@/db/client";
import { placement, site } from "@/db/schema";
import { isPublicInventoryEnabled } from "@/lib/env";

/** Public read model. Private site fields (internal name, private address and contact) are never selected. */
export type PublicPlacement = {
  /** Opaque id the enquiry form submits as `placementId`. Not a private field. */
  id: string;
  slug: string;
  title: string;
  format: "WALL" | "SCREEN";
  summary: string | null;
  area: string;
  city: string;
};

export type CatalogDeps = {
  /** Reads flag from the environment by default. Only the literal "true" enables inventory. */
  inventoryEnabled?: boolean;
  now?: Date;
  /** Loads eligible rows. Defaults to the database. Injected in unit tests. */
  load?: (now: Date) => Promise<PublicPlacement[]>;
};

const eligibility = (now: Date) =>
  and(
    eq(placement.state, "READY"),
    eq(site.state, "READY"),
    isNotNull(placement.publishedAt),
    isNotNull(site.publishedAt),
    isNotNull(placement.readinessVerifiedAt),
    // Expired approval is excluded at query time, never by cache invalidation.
    gt(placement.readinessValidUntil, now),
  );

/** Eligibility query. Exported for integration tests against a real database. */
export async function queryPublicPlacements(db: DbExecutor, now: Date): Promise<PublicPlacement[]> {
  const rows = await db
    .select({
      id: placement.id,
      slug: placement.publicSlug,
      title: placement.publicTitle,
      format: placement.format,
      summary: placement.publicSummary,
      area: site.area,
      city: site.city,
    })
    .from(placement)
    .innerJoin(site, eq(placement.siteId, site.id))
    .where(eligibility(now));
  return rows;
}

/**
 * Re-validates a placement id against the same public gate as the catalog. Returns the public area
 * when still eligible, or null when it is unknown, unpublished or its approval has expired.
 */
export async function findPublicPlacementById(
  db: DbExecutor,
  id: string,
  now: Date,
): Promise<{ id: string; area: string; format: "WALL" | "SCREEN" } | null> {
  const rows = await db
    .select({ id: placement.id, area: site.area, format: placement.format })
    .from(placement)
    .innerJoin(site, eq(placement.siteId, site.id))
    .where(and(eq(placement.id, id), eligibility(now)))
    .limit(1);
  return rows[0] ?? null;
}

const loadFromDatabase = (now: Date) => queryPublicPlacements(getDb(), now);

/**
 * Published placements eligible for public display. Returns [] unless ENABLE_PUBLIC_INVENTORY is "true",
 * and never touches the database when the flag is off. A load failure degrades to [] (the empty state)
 * and is logged without request or personal data.
 */
export async function getPublicPlacements(deps: CatalogDeps = {}): Promise<PublicPlacement[]> {
  const enabled = deps.inventoryEnabled ?? isPublicInventoryEnabled();
  if (!enabled) return [];
  const load = deps.load ?? loadFromDatabase;
  try {
    return await load(deps.now ?? new Date());
  } catch (error) {
    console.error("Public catalog load failed", error instanceof Error ? error.name : "unknown error");
    return [];
  }
}
