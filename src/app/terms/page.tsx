import type { Metadata } from "next";
import { PageHeader, Section } from "@/components/ui";
import { DRAFT_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Terms (draft)",
  description: "Draft terms for the Keryx website. Not yet approved.",
  // Not indexed in any environment until the founder approves the text.
  robots: DRAFT_ROBOTS,
};

export default function Page() {
  return (
    <>
      <PageHeader title="Terms (draft)" intro="This is a draft. It has not been reviewed or approved and must not be relied on." />
      <Section>
        <p>
          These terms are a placeholder. Nothing on this website is an offer, quote or booking. Any placement is agreed
          only in a written quote that Keryx confirms, subject to availability and approvals. Reviewed terms will replace
          this page before enquiries open.
        </p>
      </Section>
    </>
  );
}
