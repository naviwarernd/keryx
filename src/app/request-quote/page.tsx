import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { ContactOptions } from "@/components/ContactOptions";
import { LeadForm } from "@/components/forms/LeadForm";
import { PageHeader, Section } from "@/components/ui";
import { getPublicPlacements } from "@/lib/catalog";
import { isPublicInventoryEnabled, isPublicLeadsEnabled } from "@/lib/env";
import { getCaptchaConfig } from "@/modules/leads/captcha-config";
import { resolvePreselection } from "@/modules/leads/form";

export const metadata: Metadata = pageMetadata({ title: "Request a quote", description: "Tell Keryx about your campaign. Wall and digital screen advertising in Greater Accra.", path: "/request-quote" });

// Flags and the catalog are read per request, never frozen at build time.
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function RequestQuote({ searchParams }: { searchParams: SearchParams }) {
  const captcha = isPublicLeadsEnabled() ? getCaptchaConfig() : null;
  if (!captcha) return <Disabled />;

  const inventoryEnabled = isPublicInventoryEnabled();
  const placements = inventoryEnabled ? await getPublicPlacements() : [];
  const preselected = resolvePreselection(await searchParams, placements, inventoryEnabled);

  return (
    <>
      <PageHeader
        title="Request a quote"
        intro="Tell us about your campaign. This sends us your request. It does not book or reserve anything."
      />
      <Section>
        <LeadForm
          kind="ADVERTISER"
          captcha={captcha}
          initial={preselected}
          placements={placements.map((p) => ({ id: p.id, title: p.title, area: p.area }))}
        />
      </Section>
    </>
  );
}

/** Shown whenever public leads are not exactly "true" (or cannot be completed safely). Never a form, never a success. */
function Disabled() {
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
