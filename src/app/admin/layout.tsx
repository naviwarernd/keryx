import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { AdminNav } from "@/components/admin/AdminNav";
import { Container, PageHeader, Section } from "@/components/ui";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { isPilotPortalEnabled } from "@/lib/env";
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
  return (
    <Container className="py-8 sm:py-10">
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
        <aside className="shrink-0 space-y-4 lg:w-56">
          <AdminNav showOrganizations={isPilotPortalEnabled()} />
          <div className="space-y-2 text-sm">
            <p className="break-words">
              Signed in as <strong>{decision.name}</strong>
              <br />
              <span className="break-all">{decision.email}</span>
            </p>
            <SignOutButton />
          </div>
        </aside>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </Container>
  );
}
