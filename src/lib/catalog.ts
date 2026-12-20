import "server-only";
import { and, asc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { getDb, type DbExecutor } from "@/db/client";
import { placement, publicSettings, site } from "@/db/schema";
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
    // Expired approval is excluded at query time, never by cache invalidation or a write. A null summary
    // means every approval was recorded with an explicit no-expiry choice at publish time.
    or(isNull(placement.readinessValidUntil), gt(placement.readinessValidUntil, now)),
    // Live check of the underlying records: any verified approval that has lapsed hides the placement.
    sql`not exists (
      select 1 from readiness_record rr
      where rr.site_id = ${site.id}
        and (rr.placement_id is null or rr.placement_id = ${placement.id})
        and rr.status = 'VERIFIED' and rr.valid_until is not null and rr.valid_until <= ${now.toISOString()}::timestamptz
    )`,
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

// ---------------------------------------------------------------------------------------------
// Filtered catalog and detail. Explicit projections: the private site columns are never selected.

export const CATALOG_PAGE_SIZE = 24;
export const CATALOG_MAX_PAGE_SIZE = 48;

export type PublicPlacementDto = {
  id: string;
  slug: string;
  format: "WALL" | "SCREEN";
  title: string;
  summary: string | null;
  area: string;
  city: string;
  /** Site-relative URL under public/, or null when no photo is set. */
  photoUrl: string | null;
  dimensions: { widthMm: number; heightMm: number } | null;
  screen: { resolutionWidthPx: number; resolutionHeightPx: number; orientation: "LANDSCAPE" | "PORTRAIT" | null; operatingHours: string | null; screens: number } | null;
  creativeSpec: string | null;
  /** Present only when staff approved it for this placement and the global setting allows display. */
  indicativePrice: { pesewas: number; currency: "GHS" } | null;
};

export type PublicPlacementDetail = PublicPlacementDto & { publicAddress: string | null };

type DtoRow = {
  id: string;
  slug: string;
  format: "WALL" | "SCREEN";
  title: string;
  summary: string | null;
  area: string;
  city: string;
  publicAddress: string | null;
  photoAssetRef: string | null;
  widthMm: number | null;
  heightMm: number | null;
  resolutionWidthPx: number | null;
  resolutionHeightPx: number | null;
  orientation: "LANDSCAPE" | "PORTRAIT" | null;
  operatingHoursSpec: unknown;
  capacity: number;
  creativeSpecPublic: string | null;
  pricePesewas: number | null;
  pricePublishApproved: boolean;
};

/** Pure projection from an eligible row to the public DTO. Unit tested. */
export function toPublicDto(row: DtoRow, allowPriceDisplay: boolean): PublicPlacementDetail {
  const hours = row.operatingHoursSpec as { summary?: unknown } | null;
  return {
    id: row.id,
    slug: row.slug,
    format: row.format,
    title: row.title,
    summary: row.summary,
    area: row.area,
    city: row.city,
    publicAddress: row.publicAddress,
    photoUrl: row.photoAssetRef ? `/${row.photoAssetRef}` : null,
    dimensions: row.format === "WALL" && row.widthMm && row.heightMm ? { widthMm: row.widthMm, heightMm: row.heightMm } : null,
    screen:
      row.format === "SCREEN" && row.resolutionWidthPx && row.resolutionHeightPx
        ? {
            resolutionWidthPx: row.resolutionWidthPx,
            resolutionHeightPx: row.resolutionHeightPx,
            orientation: row.orientation,
            operatingHours: typeof hours?.summary === "string" ? hours.summary : null,
            screens: row.capacity,
          }
        : null,
    creativeSpec: row.creativeSpecPublic,
    indicativePrice: allowPriceDisplay && row.pricePublishApproved && row.pricePesewas !== null ? { pesewas: row.pricePesewas, currency: "GHS" } : null,
  };
}

const dtoColumns = {
  id: placement.id,
  slug: placement.publicSlug,
  format: placement.format,
  title: placement.publicTitle,
  summary: placement.publicSummary,
  area: site.area,
  city: site.city,
  publicAddress: site.publicAddress,
  photoAssetRef: placement.photoAssetRef,
  widthMm: placement.widthMm,
  heightMm: placement.heightMm,
  resolutionWidthPx: placement.resolutionWidthPx,
  resolutionHeightPx: placement.resolutionHeightPx,
  orientation: placement.orientation,
  operatingHoursSpec: placement.operatingHoursSpec,
  capacity: placement.capacity,
  creativeSpecPublic: placement.creativeSpecPublic,
  pricePesewas: placement.pricePesewas,
  pricePublishApproved: placement.pricePublishApproved,
};

async function priceAllowed(db: DbExecutor): Promise<boolean> {
  const [row] = await db.select({ allow: publicSettings.allowPriceDisplay }).from(publicSettings).where(eq(publicSettings.id, 1)).limit(1);
  return row?.allow === true;
}

export type CatalogQuery = { format?: "WALL" | "SCREEN"; area?: string; cursor?: string; limit?: number };

/** Opaque cursor over the slug (the list is ordered by slug). */
export const encodeCatalogCursor = (slug: string): string => Buffer.from(slug, "utf8").toString("base64url");
export function decodeCatalogCursor(value: string): string | null {
  if (value.length > 200) return null;
  const slug = Buffer.from(value, "base64url").toString("utf8");
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? slug : null;
}

/** Eligible placements, filtered, ordered by slug, keyset paginated. Reused by the sitemap with a large limit. */
export async function queryCatalogPage(db: DbExecutor, now: Date, query: CatalogQuery = {}): Promise<{ items: PublicPlacementDto[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(query.limit ?? CATALOG_PAGE_SIZE, 1), CATALOG_MAX_PAGE_SIZE);
  const after = query.cursor ? decodeCatalogCursor(query.cursor) : null;
  const rows = await db
    .select(dtoColumns)
    .from(placement)
    .innerJoin(site, eq(placement.siteId, site.id))
    .where(
      and(
        eligibility(now),
        query.format ? eq(placement.format, query.format) : undefined,
        query.area ? sql`lower(${site.area}) = lower(${query.area})` : undefined,
        after ? gt(placement.publicSlug, after) : undefined,
      ),
    )
    .orderBy(asc(placement.publicSlug))
    .limit(limit + 1);
  const allow = await priceAllowed(db);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => {
      const { publicAddress, ...dto } = toPublicDto(r, allow);
      void publicAddress;
      return dto;
    }),
    nextCursor: rows.length > limit && last ? encodeCatalogCursor(last.slug) : null,
  };
}

export async function queryPlacementBySlug(db: DbExecutor, slug: string, now: Date): Promise<PublicPlacementDetail | null> {
  const [row] = await db.select(dtoColumns).from(placement).innerJoin(site, eq(placement.siteId, site.id)).where(and(eq(placement.publicSlug, slug), eligibility(now))).limit(1);
  return row ? toPublicDto(row, await priceAllowed(db)) : null;
}

/** Distinct areas of eligible placements, for the filter control. */
export async function queryCatalogAreas(db: DbExecutor, now: Date): Promise<string[]> {
  const rows = await db.select({ area: site.area }).from(placement).innerJoin(site, eq(placement.siteId, site.id)).where(eligibility(now)).groupBy(site.area).orderBy(asc(site.area));
  return rows.map((r) => r.area);
}

/** Flag-aware wrappers. Flag off returns an empty catalog and never touches the database. */
export async function listPublicCatalog(query: CatalogQuery = {}, deps: { inventoryEnabled?: boolean; now?: Date } = {}): Promise<{ items: PublicPlacementDto[]; nextCursor: string | null }> {
  if (!(deps.inventoryEnabled ?? isPublicInventoryEnabled())) return { items: [], nextCursor: null };
  try {
    return await queryCatalogPage(getDb(), deps.now ?? new Date(), query);
  } catch (error) {
    console.error("Public catalog load failed", error instanceof Error ? error.name : "unknown error");
    return { items: [], nextCursor: null };
  }
}

export async function findPublicPlacementBySlug(slug: string, deps: { inventoryEnabled?: boolean; now?: Date } = {}): Promise<PublicPlacementDetail | null> {
  if (!(deps.inventoryEnabled ?? isPublicInventoryEnabled())) return null;
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null;
  try {
    return await queryPlacementBySlug(getDb(), slug, deps.now ?? new Date());
  } catch (error) {
    console.error("Public placement load failed", error instanceof Error ? error.name : "unknown error");
    return null;
  }
}

export async function listPublicAreas(deps: { inventoryEnabled?: boolean; now?: Date } = {}): Promise<string[]> {
  if (!(deps.inventoryEnabled ?? isPublicInventoryEnabled())) return [];
  try {
    return await queryCatalogAreas(getDb(), deps.now ?? new Date());
  } catch (error) {
    console.error("Public areas load failed", error instanceof Error ? error.name : "unknown error");
    return [];
  }
}
