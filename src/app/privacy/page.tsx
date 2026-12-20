import type { Metadata } from "next";
import { PageHeader, Section } from "@/components/ui";
import { DRAFT_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Privacy (draft)",
  description: "Draft privacy notice for the Keryx website. Not yet approved.",
  // Not indexed in any environment until the founder approves the text.
  robots: DRAFT_ROBOTS,
};

export default function Page() {
  return (
    <>
      <PageHeader title="Privacy (draft)" intro="This is a draft. It has not been reviewed or approved and must not be relied on." />
      <Section>
        <p>
          The enquiry forms stay closed until this notice has been reviewed and approved. Before they open, this page
          will be replaced with a reviewed notice describing what is collected, why, who can see it, how long it is
          kept and how to contact us about it.
        </p>
      </Section>
    </>
  );
}
