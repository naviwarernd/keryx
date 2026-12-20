import "server-only";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { getDb, type Database } from "@/db/client";
import { placement, site } from "@/db/schema";
import { isPublicInventoryEnabled } from "@/lib/env";

/** Public read model. Private site fields (internal name, private address and contact) are never selected. */
export type PublicPlacement = {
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

/** Eligibility query. Exported for integration tests against a real database. */
export async function queryPublicPlacements(db: Database, now: Date): Promise<PublicPlacement[]> {
  const rows = await db
    .select({
      slug: placement.publicSlug,
      title: placement.publicTitle,
      format: placement.format,
      summary: placement.publicSummary,
      area: site.area,
      city: site.city,
    })
    .from(placement)
    .innerJoin(site, eq(placement.siteId, site.id))
    .where(
      and(
        eq(placement.state, "READY"),
        eq(site.state, "READY"),
        isNotNull(placement.publishedAt),
        isNotNull(site.publishedAt),
        isNotNull(placement.readinessVerifiedAt),
        // Expired approval is excluded at query time, never by cache invalidation.
        gt(placement.readinessValidUntil, now),
      ),
    );
  return rows;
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
