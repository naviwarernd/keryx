import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PortalDenied, PortalSignIn, StatusChip } from "@/components/portal/text";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { getDb } from "@/db/client";
import { isPilotPortalEnabled } from "@/lib/env";
import { resolvePortalListAccess } from "@/modules/portal/page-access";
import { listPortalBookings } from "@/modules/portal/service";
import { formatDay } from "@/components/portal/text";

export const metadata: Metadata = { title: "Advertiser portal", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const ROLE: Record<string, string> = { ADVERTISER_ADMIN: "Admin", ADVERTISER_VIEWER: "Viewer" };
const linkClass = "font-semibold underline underline-offset-2 hover:text-teal";

export default async function PortalHome({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isPilotPortalEnabled()) notFound();
  const query = await searchParams;
  const access = await resolvePortalListAccess(query.organization);

  if (access.kind === "signin") return <PortalSignIn />;
  if (access.kind !== "ok" && access.kind !== "choose") return <PortalDenied />;

  if (access.kind === "choose") {
    return (
      <div className="max-w-2xl space-y-4">
        <h1 className="text-3xl font-bold sm:text-4xl">Choose an organization</h1>
        <p>Your account belongs to more than one organization. Choose which one to open. You can switch at any time.</p>
        <ul className="space-y-3" aria-label="Your organizations">
          {access.organizations.map((o) => (
            <li key={o.id} className="rounded-lg border border-midnight/15 bg-white p-4">
              <Link href={`/portal?organization=${o.id}`} className={`${linkClass} break-words text-lg`}>
                {o.displayName}
              </Link>
              <p className="text-sm">Role: {ROLE[o.role] ?? o.role}</p>
            </li>
          ))}
        </ul>
        <SignOutButton redirectTo="/portal" />
      </div>
    );
  }

  const { member, organizations } = access;
  const bookings = await listPortalBookings(getDb(), { userId: member.userId, organizationId: member.organizationId });
  const current = organizations.find((o) => o.id === member.organizationId);
  const suffix = organizations.length > 1 ? `?organization=${member.organizationId}` : "";
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wider">Advertiser portal</p>
        <h1 className="break-words text-3xl font-bold sm:text-4xl">{current?.displayName ?? "Your organization"}</h1>
        <p className="mt-2">
          Signed in as <span className="break-all font-semibold">{member.email}</span> · Role: <strong>{ROLE[member.role] ?? member.role}</strong>
        </p>
        {organizations.length > 1 ? (
          <p className="mt-2">
            <Link href="/portal?organization=" className={linkClass} data-testid="switch-organization">
              Switch organization
            </Link>
          </p>
        ) : null}
      </div>
      <section aria-labelledby="campaigns-heading" className="rounded-lg border border-midnight/15 bg-white p-4 sm:p-6">
        <h2 id="campaigns-heading" className="mb-3 text-xl font-bold">Campaigns</h2>
        {bookings.length === 0 ? (
          <p data-testid="campaigns-empty">Your campaigns will appear here once your first booking is confirmed.</p>
        ) : (
          <ul className="space-y-3" data-testid="campaign-list">
            {bookings.map((b) => (
              <li key={b.id} className="rounded-lg border border-midnight/15 p-4" data-testid="campaign-item">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Link href={`/portal/bookings/${b.id}${suffix}`} className={`${linkClass} text-lg`}>
                    {b.reference}
                  </Link>
                  <StatusChip label={b.statusLabel} />
                </div>
                <p className="mt-1 break-words">{b.placements.map((p) => `${p.title} (${p.area})`).join(", ") || "Placement details unavailable"}</p>
                <p className="text-sm">
                  {formatDay(b.startDate)} to {formatDay(b.endDate)} · Invoice: {b.paymentLabel}
                  {b.blockerCount > 0 ? ` · ${b.blockerCount === 1 ? "1 item needs attention" : `${b.blockerCount} items need attention`}` : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-sm">
        Need help? <Link href="/contact" className={linkClass}>Contact Keryx</Link>.
      </p>
      <SignOutButton redirectTo="/portal" />
    </div>
  );
}
