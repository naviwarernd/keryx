import type { Metadata } from "next";
import { ContactOptions } from "@/components/ContactOptions";
import { PageHeader, Section } from "@/components/ui";

export const metadata: Metadata = {
  title: "Request a quote",
  description: "Keryx is not accepting enquiries through this website yet.",
};

// The enquiry form is delivered in a later release and needs privacy readiness first.
export default function RequestQuote() {
  return (
    <>
      <PageHeader title="Enquiries are not open yet" intro="This website does not accept quote or host requests yet." />
      <Section>
        <p>
          We are still assessing our first locations in Greater Accra. No form is available, and nothing you type on
          this site is sent to us.
        </p>
        <ContactOptions />
      </Section>
    </>
  );
}
