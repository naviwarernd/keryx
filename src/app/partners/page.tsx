import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { ContactOptions } from "@/components/ContactOptions";
import { LeadForm } from "@/components/forms/LeadForm";
import { PageHeader, Section } from "@/components/ui";
import { isPublicLeadsEnabled } from "@/lib/env";
import { getCaptchaConfig } from "@/modules/leads/captcha-config";

export const metadata: Metadata = pageMetadata({ title: "For property owners and venues", description: "Own a suitable wall or host an indoor display? Ask Keryx to evaluate it as a placement.", path: "/partners" });

// The form and its disabled mode depend on flags read per request.
export const dynamic = "force-dynamic";

export default function Partners() {
  const captcha = isPublicLeadsEnabled() ? getCaptchaConfig() : null;
  return (
    <>
      <PageHeader
        title="For property owners and venues"
        intro="Have a suitable wall or an indoor display? Ask us to evaluate it."
      />
      <Section title="What we look at">
        <ul className="list-disc space-y-2 pl-6">
          <li>Whether the wall or space is suitable for advertising and visible to the public.</li>
          <li>Your authority over the wall or venue, which we confirm later in a private process.</li>
          <li>Any local approvals that apply to the placement.</li>
        </ul>
      </Section>
      <Section title="What to expect" tone="white">
        <p>
          Evaluation does not guarantee a partnership. Terms are agreed in writing before a placement is offered to
          advertisers. Keryx does not promise a fixed payout.
        </p>
        <p>We do not ask for title documents or your home address to start a conversation.</p>
      </Section>
      <Section id="enquire" title="Tell us about your wall or venue">
        {captcha ? (
          <>
            <p>This sends us your enquiry. It does not start an agreement or guarantee a partnership.</p>
            <LeadForm kind="HOST" captcha={captcha} />
          </>
        ) : (
          <>
            <p>
              Host enquiries are not open yet. No form is available, and nothing you type on this site is sent to us.
            </p>
            <ContactOptions />
          </>
        )}
      </Section>
    </>
  );
}
