import type { Metadata } from "next";
import { ButtonLink, Container } from "@/components/ui";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <Container className="py-16 sm:py-24">
      <p className="mb-3 text-sm font-semibold uppercase tracking-wider text-teal">404</p>
      <h1 className="max-w-3xl text-4xl font-bold leading-tight sm:text-5xl">We can&apos;t find that page</h1>
      <p className="mt-4 max-w-2xl text-lg">The page may have moved, or the address may be mistyped.</p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row">
        <ButtonLink href="/">Go to the home page</ButtonLink>
        <ButtonLink href="/locations" variant="secondary">
          See locations
        </ButtonLink>
      </div>
    </Container>
  );
}
