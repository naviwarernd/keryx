import type { Metadata } from "next";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { pageMetadata } from "@/lib/seo";
import { ButtonLink, PageHeader, Section } from "@/components/ui";

export const metadata: Metadata = pageMetadata({ title: "Wall advertising in Greater Accra", description: "Keryx Wall is static advertising on approved building walls, with one advertiser per period.", path: "/advertise/wall" });

export default function Wall() {
  return (
    <>
      <BreadcrumbJsonLd trail={[["Advertise", "/advertise"], ["Wall advertising", "/advertise/wall"]]} />
      <PageHeader eyebrow="Keryx Wall" title="Wall advertising" intro="Static advertising on building walls that Keryx has evaluated and has permission to use." />
      <Section title="What it is">
        <p>
          A wall placement is artwork shown on one approved wall. A single advertiser holds the wall for an agreed period,
          so your message is not shared with other brands.
        </p>
        <p>Walls are offered only after rights, owner authority and any required local approvals are confirmed.</p>
      </Section>
      <Section title="Specifications" tone="white">
        <p>
          Dimensions, orientation and artwork requirements are specific to each wall. We confirm them for the placement
          you ask about, and you receive them before you approve anything.
        </p>
        <p>Pricing is confirmed in a written quote. Keryx does not publish prices yet.</p>
      </Section>
      <Section title="Evidence of delivery">
        <p>For walls, delivery evidence is dated photographs of your artwork in place.</p>
        <div className="pt-2">
          <ButtonLink href="/request-quote">Request a wall placement</ButtonLink>
        </div>
      </Section>
    </>
  );
}
