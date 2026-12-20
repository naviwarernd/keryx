import type { Metadata } from "next";
import { LocationsEmpty } from "@/components/LocationsEmpty";
import { Card, Container, PageHeader } from "@/components/ui";
import { getPublicPlacements } from "@/lib/catalog";

// Eligibility (published, readiness verified, not expired) is evaluated per request, never cached at build.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Locations",
  description: "Keryx wall and screen locations in Greater Accra. Only verified, published placements are listed.",
};

export default async function Locations() {
  const placements = await getPublicPlacements();
  return (
    <>
      <PageHeader title="Locations" intro="Only verified, published placements appear here." />
      <Container className="py-12 sm:py-16">
        {placements.length === 0 ? (
          <LocationsEmpty />
        ) : (
          <ul className="grid gap-6 md:grid-cols-2">
            {placements.map((p) => (
              <li key={p.slug}>
                <Card title={p.title}>
                  <p className="text-sm">
                    {p.area}, {p.city} &middot; {p.format === "WALL" ? "Wall" : "Screen"}
                  </p>
                  {p.summary ? <p>{p.summary}</p> : null}
                  <p className="font-semibold">Enquire for availability</p>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </Container>
    </>
  );
}
