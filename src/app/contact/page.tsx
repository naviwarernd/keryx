import type { Metadata } from "next";
import { ButtonLink, PageHeader, Section } from "@/components/ui";
import { ContactOptions } from "@/components/ContactOptions";
import { getPublicEnv } from "@/lib/public-env";

export const metadata: Metadata = {
  title: "Contact",
  description: "How to contact Keryx.",
};

export default function Contact() {
  const { NEXT_PUBLIC_CONTACT_EMAIL: email, NEXT_PUBLIC_WHATSAPP_NUMBER: whatsapp } = getPublicEnv();
  const hasContact = Boolean(email || whatsapp);
  return (
    <>
      <PageHeader title="Contact Keryx" intro="Ask about advertising or hosting." />
      <Section title={hasContact ? "Contact options" : "Contact details"}>
        {hasContact ? (
          <ContactOptions />
        ) : (
          <p>Contact details will be published here once they are confirmed. Keryx is not taking enquiries yet.</p>
        )}
        <ButtonLink href="/request-quote" variant="secondary">
          Enquiries are not open yet
        </ButtonLink>
      </Section>
    </>
  );
}
