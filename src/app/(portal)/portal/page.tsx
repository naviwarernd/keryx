import type { Metadata } from "next";
import Link from "next/link";
import { SignInButton } from "@/components/auth/SignInButton";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { getDb } from "@/db/client";
import { isPilotPortalEnabled } from "@/lib/env";
import { notFound } from "next/navigation";
import { getCurrentMembership } from "@/modules/identity/membership-access";
import { getOwnOrganization } from "@/modules/organizations/portal-queries";

export const metadata: Metadata = { title: "Advertiser portal", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const ROLE: Record<string, string> = { ADVERTISER_ADMIN: "Admin", ADVERTISER_VIEWER: "Viewer" };

export default async function PortalHome() {
  if (!isPilotPortalEnabled()) notFound();
  const decision = await getCurrentMembership();

  if (!decision.allowed) {
    if (decision.reason === "NO_SESSION" || decision.reason === "SESSION_EXPIRED") {
      return (
        <div className="max-w-2xl space-y-4">
          <h1 className="text-3xl font-bold sm:text-4xl">Advertiser portal</h1>
          <p>Sign in with the Google account your invitation was issued for.</p>
          <SignInButton callbackURL="/portal" errorCallbackURL="/portal?error=1" />
        </div>
      );
    }
    // One denial for everything else: unverified email, no membership, revoked, inactive organization.
    return (
      <div className="max-w-2xl space-y-4">
        <h1 className="text-3xl font-bold sm:text-4xl">No portal access</h1>
        <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">
          This account does not have access to an advertiser portal.
        </p>
        <p>
          If Keryx sent you an invitation link, open it while signed in with the Google account the invitation was issued for. Otherwise ask
          your Keryx contact to check your access.
        </p>
        <SignOutButton redirectTo="/portal" />
      </div>
    );
  }

  const { member } = decision;
  const org = await getOwnOrganization(getDb(), member);
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider">Advertiser portal</p>
        <h1 className="break-words text-3xl font-bold sm:text-4xl">{org?.displayName ?? "Your organization"}</h1>
        <p className="mt-2">
          Signed in as <span className="break-all font-semibold">{member.email}</span> · Role: <strong>{ROLE[member.role] ?? member.role}</strong>
        </p>
      </div>
      <section aria-labelledby="campaigns-heading" className="rounded-lg border border-midnight/15 bg-white p-4 sm:p-6">
        <h2 id="campaigns-heading" className="mb-2 text-xl font-bold">Campaigns</h2>
        <p>Your campaigns will appear here once bookings exist.</p>
      </section>
      <p className="text-sm">
        Need help? <Link href="/contact" className="font-semibold underline underline-offset-2 hover:text-teal">Contact Keryx</Link>.
      </p>
      <SignOutButton redirectTo="/portal" />
    </div>
  );
}
