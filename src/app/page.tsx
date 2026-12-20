import type { Metadata } from "next";
import Link from "next/link";
import { Container, ButtonLink, Card } from "@/components/ui";
import { LocationsEmpty } from "@/components/LocationsEmpty";
import { JsonLd } from "@/components/JsonLd";
import { getPublicPlacements } from "@/lib/catalog";
import { HOME_FAQ } from "@/lib/home-faq";
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE, pageMetadata } from "@/lib/seo";
import { faqJsonLd } from "@/lib/structured-data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({ title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, path: "/", absoluteTitle: true });

const STEPS = [
  ["Request", "Tell us what you want to advertise and where."],
  ["Confirm placement and quote", "We check availability and approvals, then send a quote."],
  ["Approve creative", "You approve the artwork before anything runs."],
  ["Receive delivery evidence", "We report what was delivered, using the evidence that applies to the format."],
] as const;

export default async function Home() {
  const placements = await getPublicPlacements();
  return (
    <>
      <JsonLd data={faqJsonLd(HOME_FAQ)} />
      <section className="on-dark bg-midnight text-cream">
        <Container className="py-16 sm:py-24">
          <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl lg:text-6xl">Make your message seen.</h1>
          <p className="mt-6 max-w-2xl text-lg">
            Keryx is building a local advertising network in Greater Accra, connecting businesses with proposed wall
            placements and indoor digital screens.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <ButtonLink href="/request-quote" variant="light">
              Get a quote
            </ButtonLink>
            <ButtonLink href="/partners" variant="light">
              Become a host
            </ButtonLink>
          </div>
        </Container>
      </section>

      <section aria-labelledby="formats-heading">
        <Container className="py-12 sm:py-16">
          <h2 id="formats-heading" className="mb-6 text-3xl font-bold">
            Two ways to be seen
          </h2>
          <div className="grid gap-6 md:grid-cols-2">
            <Card title="Wall Advertising">
              <p>Static advertising on approved building walls, with a single advertiser per period.</p>
              <p className="text-sm">Subject to site availability and approvals.</p>
              <Link href="/advertise/wall" className="touch-target inline-flex items-center font-semibold text-teal underline underline-offset-4">
                About wall advertising
              </Link>
            </Card>
            <Card title="Digital Screens">
              <p>Rotating video and image ads on indoor screens in commercial venues.</p>
              <p className="text-sm">Subject to site availability and approvals.</p>
              <Link href="/advertise/screens" className="touch-target inline-flex items-center font-semibold text-teal underline underline-offset-4">
                About digital screens
              </Link>
            </Card>
          </div>
        </Container>
      </section>

      <section aria-labelledby="locations-heading" className="bg-white">
        <Container className="py-12 sm:py-16">
          <h2 id="locations-heading" className="mb-6 text-3xl font-bold">
            Locations
          </h2>
          {placements.length === 0 ? (
            <LocationsEmpty />
          ) : (
            <p>
              <Link href="/locations" className="font-semibold text-teal underline underline-offset-4">
                See published locations
              </Link>
            </p>
          )}
        </Container>
      </section>

      <section aria-labelledby="how-heading">
        <Container className="py-12 sm:py-16">
          <h2 id="how-heading" className="mb-2 text-3xl font-bold">
            How it works
          </h2>
          <p className="mb-6 max-w-3xl">Confirmation depends on availability and approval. There is no instant checkout.</p>
          <ol className="grid gap-4 md:grid-cols-4">
            {STEPS.map(([title, text], index) => (
              <li key={title} className="rounded-lg border border-midnight/15 bg-white p-5">
                <span className="text-sm font-semibold text-teal">Step {index + 1}</span>
                <h3 className="mt-1 text-lg font-bold">{title}</h3>
                <p className="mt-2 text-base">{text}</p>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      <section aria-labelledby="host-heading" className="bg-white">
        <Container className="py-12 sm:py-16">
          <h2 id="host-heading" className="mb-4 text-3xl font-bold">
            Have a suitable wall or an indoor display?
          </h2>
          <p className="mb-6 max-w-3xl">
            We evaluate each wall or venue before any partnership. Hosting is conditional on that evaluation, and Keryx
            does not promise a fixed payout.
          </p>
          <ButtonLink href="/partners" variant="secondary">
            Become a host
          </ButtonLink>
        </Container>
      </section>

      <section aria-labelledby="faq-heading">
        <Container className="py-12 sm:py-16">
          <h2 id="faq-heading" className="mb-6 text-3xl font-bold">
            Questions
          </h2>
          <div className="max-w-3xl space-y-3">
            {HOME_FAQ.map(([q, a]) => (
              <details key={q} className="rounded-lg border border-midnight/15 bg-white">
                <summary className="touch-target flex items-center px-4 py-2 font-semibold">{q}</summary>
                <p className="px-4 pb-4">{a}</p>
              </details>
            ))}
          </div>
        </Container>
      </section>
    </>
  );
}
