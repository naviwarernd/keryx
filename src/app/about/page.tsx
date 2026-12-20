import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { ButtonLink, PageHeader, Section } from "@/components/ui";
import { ContactOptions } from "@/components/ContactOptions";

export const metadata: Metadata = pageMetadata({ title: "About Keryx", description: "Keryx is an emerging Ghana-based business building wall and indoor screen advertising in Greater Accra.", path: "/about" });

export default function About() {
  return (
    <>
      <PageHeader title="About Keryx" intro="Make your message seen." />
      <Section title="Who we are">
        <p>
          Keryx is an emerging Ghana-based business. We are building a local advertising network in Greater Accra with two
          formats: approved building walls and hosted indoor digital screens.
        </p>
        <p>
          We are at an early stage. We are assessing our first locations and have not launched a live network, so we do
          not list placements, clients or results.
        </p>
      </Section>
      <Section title="What we aim to do" tone="white">
        <p>
          Give local businesses a clear way to advertise where people go, with plain terms, written quotes and honest
          evidence of delivery.
        </p>
      </Section>
      <Section title="Get in touch">
        <ContactOptions />
        <ButtonLink href="/request-quote">Get a quote</ButtonLink>
      </Section>
    </>
  );
}
