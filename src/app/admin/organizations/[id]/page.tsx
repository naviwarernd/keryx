import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageStaff } from "@/app/admin/staff";
import { formatDateTime } from "@/components/admin/format";
import { InviteMemberForm } from "@/components/admin/InviteMemberForm";
import { linkClass, panelClass, secondaryButtonClass } from "@/components/admin/styles";
import { getDb } from "@/db/client";
import { DRAFT_ROBOTS } from "@/lib/seo";
import { AdminError } from "@/modules/admin/errors";
import { getOrganization } from "@/modules/organizations/service";
import { revokeInvitationAction, revokeMemberAction } from "../actions";
import { requirePortalFlag } from "../guard";

export const metadata: Metadata = { title: "Organization", robots: DRAFT_ROBOTS };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  created: "Organization created.",
  "invitation-revoked": "Invitation revoked. Its link no longer works.",
  "member-revoked": "Member access revoked. It ends on their next request.",
};
const ERRORS: Record<string, string> = {
  VERSION_CONFLICT: "This record changed since you opened it. The page now shows the latest state; check it and try again.",
  INVALID_TRANSITION: "That change is not allowed in the current state.",
  VALIDATION_ERROR: "Review the details and try again.",
  FORBIDDEN: "Your staff role cannot make this change.",
};
const ROLE: Record<string, string> = { ADVERTISER_ADMIN: "Admin", ADVERTISER_VIEWER: "Viewer" };
const STATUS: Record<string, string> = { PENDING: "Pending", ACCEPTED: "Accepted", REVOKED: "Revoked", EXPIRED: "Expired", ACTIVE: "Active" };

export default async function OrganizationDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  requirePortalFlag();
  const staff = await requirePageStaff();
  const { id } = await params;
  const query = await searchParams;
  let detail: Awaited<ReturnType<typeof getOrganization>>;
  try {
    detail = await getOrganization(getDb(), staff, id);
  } catch (error) {
    if (error instanceof AdminError && error.code === "NOT_FOUND") notFound();
    throw error;
  }
  const { organization, members, invitations } = detail;
  const notice = typeof query.notice === "string" ? NOTICES[query.notice] : undefined;
  const errorCode = typeof query.error === "string" ? query.error : undefined;

  return (
    <div className="space-y-6">
      <p><Link href="/admin/organizations" className={linkClass}>Back to organizations</Link></p>
      <div>
        <h1 className="break-words text-3xl font-bold sm:text-4xl">{organization.displayName}</h1>
        <p className="mt-1">{organization.lifecycle === "ACTIVE" ? "Active" : "Not active"} · created {formatDateTime(organization.createdAt)}</p>
      </div>
      {notice ? <p role="status" className="rounded-lg border-2 border-teal bg-white p-3 font-semibold">{notice}</p> : null}
      {errorCode ? <p role="alert" className="rounded-lg border-2 border-midnight bg-white p-3 font-semibold">{ERRORS[errorCode] ?? "Something went wrong. Try again."}</p> : null}

      <section aria-labelledby="members-heading" className={panelClass}>
        <h2 id="members-heading" className="mb-3 text-xl font-bold">Members</h2>
        {members.length === 0 ? (
          <p>No members yet. Invite someone below.</p>
        ) : (
          <ul className="divide-y divide-midnight/15">
            {members.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="break-words font-semibold">{m.name}</p>
                  <p className="break-all text-sm">{m.email} · {ROLE[m.role] ?? m.role} · {STATUS[m.status] ?? m.status}</p>
                </div>
                {m.status === "ACTIVE" ? (
                  <form action={revokeMemberAction} aria-label={`Revoke access for ${m.email}`}>
                    <input type="hidden" name="organizationId" value={organization.id} />
                    <input type="hidden" name="userId" value={m.userId} />
                    <input type="hidden" name="expectedVersion" value={m.version} />
                    <button type="submit" className={secondaryButtonClass}>Revoke access<span className="sr-only"> for {m.email}</span></button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="invitations-heading" className={panelClass}>
        <h2 id="invitations-heading" className="mb-3 text-xl font-bold">Invitations</h2>
        {invitations.length === 0 ? (
          <p>No invitations yet.</p>
        ) : (
          <ul className="divide-y divide-midnight/15">
            {invitations.map((inv) => (
              <li key={inv.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="break-all font-semibold">{inv.intendedVerifiedEmail}</p>
                  <p className="text-sm">{ROLE[inv.role] ?? inv.role} · {STATUS[inv.status] ?? inv.status} · expires {formatDateTime(inv.expiresAt)}</p>
                </div>
                {inv.status === "PENDING" ? (
                  <form action={revokeInvitationAction} aria-label={`Revoke invitation for ${inv.intendedVerifiedEmail}`}>
                    <input type="hidden" name="organizationId" value={organization.id} />
                    <input type="hidden" name="invitationId" value={inv.id} />
                    <button type="submit" className={secondaryButtonClass}>Revoke invitation<span className="sr-only"> for {inv.intendedVerifiedEmail}</span></button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {organization.lifecycle === "ACTIVE" ? (
        <section aria-labelledby="invite-heading" className={panelClass}>
          <h2 id="invite-heading" className="mb-3 text-xl font-bold">Invite a member</h2>
          <InviteMemberForm organizationId={organization.id} />
        </section>
      ) : null}
    </div>
  );
}
