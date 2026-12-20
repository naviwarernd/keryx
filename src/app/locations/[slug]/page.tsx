import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { pageMetadata } from "@/lib/seo";
import { ButtonLink, Container, PageHeader } from "@/components/ui";
import { findPublicPlacementBySlug } from "@/lib/catalog";
import { formatGhs } from "@/lib/money";

// Eligibility is evaluated per request so unpublished or expired placements stop resolving immediately.
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const p = await findPublicPlacementBySlug(slug);
  if (!p) return { title: "Location not available", robots: { index: false, follow: true } };
  return pageMetadata({
    title: p.title,
    description: p.summary ?? `${p.format === "WALL" ? "Wall" : "Screen"} in ${p.area}, ${p.city}. Subject to site availability and approvals.`,
    path: `/locations/${slug}`,
  });
}

const ORIENTATION = { LANDSCAPE: "Landscape", PORTRAIT: "Portrait" } as const;

export default async function LocationDetail({ params }: Params) {
  const { slug } = await params;
  const p = await findPublicPlacementBySlug(slug);
  if (!p) notFound();

  const specs: Array<[string, string]> = [["Format", p.format === "WALL" ? "Wall" : "Screen"]];
  if (p.dimensions) specs.push(["Size", `${p.dimensions.widthMm} mm wide by ${p.dimensions.heightMm} mm high`]);
  if (p.screen) {
    specs.push(["Resolution", `${p.screen.resolutionWidthPx} by ${p.screen.resolutionHeightPx} pixels`]);
    if (p.screen.orientation) specs.push(["Orientation", ORIENTATION[p.screen.orientation]]);
    specs.push(["Screens", String(p.screen.screens)]);
    if (p.screen.operatingHours) specs.push(["Operating hours", p.screen.operatingHours]);
  }
  if (p.creativeSpec) specs.push(["Creative specification", p.creativeSpec]);

  return (
    <>
      <BreadcrumbJsonLd trail={[["Locations", "/locations"], [p.title, `/locations/${slug}`]]} />
      <PageHeader title={p.title} intro={`${p.area}, ${p.city}`} eyebrow={p.format === "WALL" ? "Wall" : "Screen"} />
      <Container className="py-12 sm:py-16">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            {p.photoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.photoUrl} loading="lazy" decoding="async" alt={`${p.title}, ${p.area}`} className="h-auto w-full rounded-lg border border-midnight/15" />
            ) : null}
            {p.summary ? <p className="mt-6 text-lg">{p.summary}</p> : null}
            {p.publicAddress ? <p className="mt-4">{p.publicAddress}</p> : null}
          </div>
          <div>
            <h2 className="mb-4 text-2xl font-bold">Specifications</h2>
            <dl className="grid gap-3 sm:grid-cols-[max-content_1fr] sm:gap-x-6">
              {specs.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="font-semibold">{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            {p.indicativePrice ? (
              <p className="mt-6" data-testid="indicative-price">
                <span className="font-semibold">{formatGhs(p.indicativePrice.pesewas)}</span>{" "}
                <span>(indicative, before applicable taxes; production extra)</span>
              </p>
            ) : (
              <p className="mt-6">Pricing is confirmed in your quote.</p>
            )}
            <p className="mt-6" data-testid="availability-note">Subject to site availability and approvals.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <ButtonLink href={`/request-quote?placement=${encodeURIComponent(p.slug)}`}>Request a quote for this location</ButtonLink>
              <ButtonLink href="/locations" variant="secondary">All locations</ButtonLink>
            </div>
          </div>
        </div>
      </Container>
    </>
  );
}
