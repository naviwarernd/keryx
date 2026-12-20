import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { PageHeader, Section } from "@/components/ui";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { getCurrentStaff } from "@/modules/identity/access";

export const metadata: Metadata = {
  title: "Admin",
  robots: DRAFT_ROBOTS,
};

export const dynamic = "force-dynamic";

const SESSION_COOKIES = ["better-auth.session_token", "__Secure-better-auth.session_token"];

/**
 * Gate for every page under /admin. This is a UX layer: it redirects visitors without a session and
 * shows a denial state to everyone else. Route Handlers and domain services enforce access themselves
 * with requireStaff / guardStaffRoute, and every request re-reads session and staff rows.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const jar = await cookies();
  // No session cookie: nothing to look up, so no database is needed to send the visitor to sign in.
  if (!SESSION_COOKIES.some((name) => jar.has(name))) redirect("/login");

  const decision = await getCurrentStaff();
  if (!decision.allowed) {
    if (decision.reason === "NO_SESSION" || decision.reason === "SESSION_EXPIRED") redirect("/login");
    return (
      <>
        <PageHeader title="Access denied" intro="This account does not have staff access." />
        <Section>
          <p className="mb-6 max-w-2xl">
            Staff access needs a verified Google email and an active staff membership. Ask the Keryx owner if you think this is a mistake.
          </p>
          <SignOutButton />
        </Section>
      </>
    );
  }
  return children;
}
