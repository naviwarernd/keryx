import type { Metadata } from "next";
import { ButtonLink, PageHeader, Section } from "@/components/ui";

export const metadata: Metadata = {
  title: "For property owners and venues",
  description: "Own a suitable wall or host an indoor display? Ask Keryx to evaluate it as a placement.",
};

export default function Partners() {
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
      <Section>
        <ButtonLink href="/request-quote">Become a host</ButtonLink>
      </Section>
    </>
  );
}
