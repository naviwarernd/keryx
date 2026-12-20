import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { LocationsEmpty } from "@/components/LocationsEmpty";
import { ButtonLink, Container, PageHeader } from "@/components/ui";
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from "@/components/admin/styles";
import { listPublicAreas, listPublicCatalog } from "@/lib/catalog";
import { catalogHref, parseCatalogFilters } from "@/lib/catalog-filters";
import { isPublicInventoryEnabled } from "@/lib/env";

// Eligibility (published, readiness verified, not expired) is evaluated per request, never cached at build.
export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({ title: "Locations", description: "Keryx wall and screen locations in Greater Accra. Only verified, published placements are listed.", path: "/locations" });

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function Locations({ searchParams }: { searchParams: SearchParams }) {
  const filters = parseCatalogFilters(await searchParams);
  const enabled = isPublicInventoryEnabled();
  const [page, areas] = await Promise.all([
    listPublicCatalog({ format: filters.format, area: filters.area, cursor: filters.cursor }, { inventoryEnabled: enabled }),
    listPublicAreas({ inventoryEnabled: enabled }),
  ]);
  const filtered = Boolean(filters.format || filters.area);

  return (
    <>
      <PageHeader title="Locations" intro="Only verified, published placements appear here. Subject to site availability and approvals." />
      <Container className="py-12 sm:py-16">
        {!enabled || (page.items.length === 0 && !filtered && !filters.cursor && areas.length === 0) ? (
          <LocationsEmpty />
        ) : (
          <>
            <form method="get" action="/locations" aria-label="Filter locations" className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label htmlFor="f-format" className={labelClass}>Format</label>
                <select id="f-format" name="format" defaultValue={filters.format?.toLowerCase() ?? ""} className={inputClass}>
                  <option value="">All formats</option>
                  <option value="wall">Wall</option>
                  <option value="screen">Screen</option>
                </select>
              </div>
              <div>
                <label htmlFor="f-area" className={labelClass}>Area</label>
                <select id="f-area" name="area" defaultValue={filters.area ?? ""} className={inputClass}>
                  <option value="">All areas</option>
                  {areas.map((a) => (
                    <option key={a} value={a}>{a}</option>
                  ))}
                  {filters.area && !areas.some((a) => a.toLowerCase() === filters.area!.toLowerCase()) ? <option value={filters.area}>{filters.area}</option> : null}
                </select>
              </div>
              <div className="flex flex-wrap items-end gap-3 sm:col-span-2">
                <button type="submit" className={primaryButtonClass}>Apply filters</button>
                <Link href="/locations" className={secondaryButtonClass}>Clear filters</Link>
              </div>
            </form>
            {filters.rejected.includes("format") || filters.rejected.includes("area") ? (
              <p role="status" className="mb-6">Some filters were not recognised and were ignored.</p>
            ) : null}

            {page.items.length === 0 ? (
              <div data-testid="locations-no-match">
                <p className="text-lg">No published locations match these filters.</p>
                <p className="mt-2">Tell us what you need and we will look at where we can place it.</p>
                <div className="mt-6 flex flex-wrap gap-3">
                  <ButtonLink href="/request-quote">Tell us where</ButtonLink>
                  {filtered ? <ButtonLink href="/locations" variant="secondary">Clear filters</ButtonLink> : null}
                </div>
              </div>
            ) : (
              <>
                <ul className="grid gap-6 md:grid-cols-2" data-testid="locations-list">
                  {page.items.map((p) => (
                    <li key={p.slug} className="rounded-lg border border-midnight/15 bg-white p-5">
                      <h2 className="text-xl font-bold">
                        <Link href={`/locations/${p.slug}`} className="underline underline-offset-2 hover:text-teal">{p.title}</Link>
                      </h2>
                      <p className="mt-1 text-sm">
                        {p.area}, {p.city} &middot; {p.format === "WALL" ? "Wall" : "Screen"}
                      </p>
                      {p.summary ? <p className="mt-3">{p.summary}</p> : null}
                      <div className="mt-4 flex flex-wrap gap-3">
                        <ButtonLink href={`/locations/${p.slug}`} variant="secondary">View details</ButtonLink>
                        <ButtonLink href={`/request-quote?placement=${encodeURIComponent(p.slug)}`}>Enquire</ButtonLink>
                      </div>
                    </li>
                  ))}
                </ul>
                {page.nextCursor ? (
                  <p className="mt-8">
                    <Link href={catalogHref(filters, page.nextCursor)} className="font-semibold underline underline-offset-2">Show more locations</Link>
                  </p>
                ) : null}
              </>
            )}
          </>
        )}
      </Container>
    </>
  );
}
