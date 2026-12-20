import "server-only";
import { and, eq, gt, isNotNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { placement, site } from "@/db/schema";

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

async function loadFromDatabase(now: Date): Promise<PublicPlacement[]> {
  const rows = await getDb()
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

/**
 * Published placements eligible for public display. Returns [] unless ENABLE_PUBLIC_INVENTORY is "true",
 * and never touches the database when the flag is off.
 */
export async function getPublicPlacements(deps: CatalogDeps = {}): Promise<PublicPlacement[]> {
  const enabled = deps.inventoryEnabled ?? process.env.ENABLE_PUBLIC_INVENTORY === "true";
  if (!enabled) return [];
  const load = deps.load ?? loadFromDatabase;
  return load(deps.now ?? new Date());
}
