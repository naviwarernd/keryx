import { ButtonLink, PageHeader, Section } from "@/components/ui";

export default function LocationNotFound() {
  return (
    <>
      <PageHeader title="This location is not available" intro="It may have been unpublished, paused or never listed." />
      <Section>
        <p className="mb-6 max-w-2xl">Browse the locations that are currently published, or tell us what you are looking for.</p>
        <div className="flex flex-wrap gap-3">
          <ButtonLink href="/locations">Back to locations</ButtonLink>
          <ButtonLink href="/request-quote" variant="secondary">Request a quote</ButtonLink>
        </div>
      </Section>
    </>
  );
}
