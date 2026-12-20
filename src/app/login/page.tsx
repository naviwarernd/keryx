import type { Metadata } from "next";
import { PageHeader, Section } from "@/components/ui";
import { SignInButton } from "@/components/auth/SignInButton";
import { DRAFT_ROBOTS } from "@/lib/seo";

export const metadata: Metadata = {
  title: "Staff sign in",
  robots: DRAFT_ROBOTS,
};

export const dynamic = "force-dynamic";

export default async function Login({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <>
      <PageHeader title="Staff sign in" intro="For Keryx staff only." />
      <Section>
        {error ? (
          <p role="alert" className="mb-6 font-semibold">
            Sign-in did not complete. Try again.
          </p>
        ) : null}
        <p className="mb-6 max-w-2xl">Sign in with the Google account Keryx has approved for staff access.</p>
        <SignInButton />
      </Section>
    </>
  );
}
