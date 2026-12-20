import { SignOutButton } from "@/components/auth/SignOutButton";
import { PageHeader, Section } from "@/components/ui";
import { getCurrentStaff } from "@/modules/identity/access";

export const dynamic = "force-dynamic";

export default async function AdminHome() {
  // Checked again here: the layout is not the only guard for this page.
  const decision = await getCurrentStaff();
  if (!decision.allowed) return null;
  return (
    <>
      <PageHeader title="Admin" intro="Signed in as Keryx staff." />
      <Section>
        <p className="mb-2">
          Signed in as <strong>{decision.name}</strong> ({decision.email}), role {decision.role}.
        </p>
        <p className="mb-6 max-w-2xl">Leads, Locations and Settings will arrive in later tasks. Nothing else is available here yet.</p>
        <SignOutButton />
      </Section>
    </>
  );
}
