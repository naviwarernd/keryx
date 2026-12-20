import type { Metadata } from "next";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { pageMetadata } from "@/lib/seo";
import { ButtonLink, PageHeader, Section } from "@/components/ui";

export const metadata: Metadata = pageMetadata({ title: "Indoor digital screen advertising in Greater Accra", description: "Keryx Screens are hosted indoor digital screens that rotate video and image ads in commercial venues.", path: "/advertise/screens" });

export default function Screens() {
  return (
    <>
      <BreadcrumbJsonLd trail={[["Advertise", "/advertise"], ["Digital screens", "/advertise/screens"]]} />
      <PageHeader
        eyebrow="Keryx Screens"
        title="Digital screen advertising"
        intro="Rotating video and image ads on indoor screens hosted in commercial venues."
      />
      <Section title="What it is">
        <p>
          Your ad runs in a slot within a loop of ads on a hosted screen. A slot is a repeating place in that loop, and
          several advertisers can share one screen.
        </p>
        <p>Screens are offered only in venues Keryx has evaluated and agreed terms with.</p>
      </Section>
      <Section title="Specifications" tone="white">
        <p>
          Resolution, orientation, slot length and operating hours depend on the screen. We confirm them for the
          placement you ask about, before you approve creative.
        </p>
        <p>Pricing is confirmed in a written quote. Keryx does not publish prices yet.</p>
      </Section>
      <Section title="Plays and audiences">
        <p>
          A play records that an ad was shown on a screen. It does not measure how many people saw it. Keryx does not
          claim audience numbers without a documented method.
        </p>
        <div className="pt-2">
          <ButtonLink href="/request-quote">Request screen advertising</ButtonLink>
        </div>
      </Section>
    </>
  );
}
