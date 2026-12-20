import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { ButtonLink, Card, Container, PageHeader } from "@/components/ui";
import Link from "next/link";

export const metadata: Metadata = pageMetadata({ title: "Advertise with Keryx", description: "Compare Keryx wall advertising and indoor digital screens, and see how an enquiry becomes a confirmed placement.", path: "/advertise" });

export default function Advertise() {
  const link = "touch-target inline-flex items-center font-semibold text-teal underline underline-offset-4";
  return (
    <>
      <PageHeader
        title="Advertise with Keryx"
        intro="Two formats, one process. Both are subject to site availability and approvals, and no placement is booked until you have a written quote and we have confirmed it."
      />
      <Container className="py-12 sm:py-16">
        <div className="grid gap-6 md:grid-cols-2">
          <Card title="Wall Advertising">
            <p>Static advertising on approved building walls. One advertiser holds a wall for each period.</p>
            <Link href="/advertise/wall" className={link}>
              Wall details
            </Link>
          </Card>
          <Card title="Digital Screens">
            <p>Rotating video and image ads on indoor screens in commercial venues. Several advertisers share a screen.</p>
            <Link href="/advertise/screens" className={link}>
              Screen details
            </Link>
          </Card>
        </div>
        <h2 className="mb-4 mt-12 text-3xl font-bold">How an enquiry becomes a campaign</h2>
        <ol className="max-w-3xl list-decimal space-y-2 pl-6">
          <li>You tell us what you want to advertise and the area you have in mind.</li>
          <li>We check availability and approvals, then send a written quote.</li>
          <li>You approve the creative.</li>
          <li>We report delivery using the evidence that applies to the format.</li>
        </ol>
        <div className="mt-8">
          <ButtonLink href="/request-quote">Get a quote</ButtonLink>
        </div>
      </Container>
    </>
  );
}
