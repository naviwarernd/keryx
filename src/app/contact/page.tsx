import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { ButtonLink, PageHeader, Section } from "@/components/ui";
import { ContactOptions } from "@/components/ContactOptions";
import { isPublicLeadsEnabled } from "@/lib/env";
import { getPublicEnv } from "@/lib/public-env";

export const metadata: Metadata = pageMetadata({ title: "Contact", description: "How to contact Keryx.", path: "/contact" });

// The call to action depends on a flag read per request.
export const dynamic = "force-dynamic";

export default function Contact() {
  const leadsOpen = isPublicLeadsEnabled();
  const { NEXT_PUBLIC_CONTACT_EMAIL: email, NEXT_PUBLIC_WHATSAPP_NUMBER: whatsapp } = getPublicEnv();
  const hasContact = Boolean(email || whatsapp);
  return (
    <>
      <PageHeader title="Contact Keryx" intro="Ask about advertising or hosting." />
      <Section title={hasContact ? "Contact options" : "Contact details"}>
        {hasContact ? (
          <ContactOptions />
        ) : (
          <p>
            Contact details will be published here once they are confirmed.
            {leadsOpen ? "" : " Keryx is not taking enquiries yet."}
          </p>
        )}
        <ButtonLink href="/request-quote" variant="secondary">
          {leadsOpen ? "Request a quote" : "Enquiries are not open yet"}
        </ButtonLink>
      </Section>
    </>
  );
}
