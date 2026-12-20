import type { invitation, membership, organization } from "@/db/schema";

export type OrganizationRow = typeof organization.$inferSelect;
export type MembershipRow = typeof membership.$inferSelect;
export type InvitationRow = typeof invitation.$inferSelect;

/** Invitation as shown to staff. Never includes the token or its hash. */
export type InvitationView = {
  id: string;
  intendedVerifiedEmail: string;
  role: InvitationRow["role"];
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  expiresAt: Date;
  createdAt: Date;
};

export type IssuedInvitation = { invitationId: string; token: string; expiresAt: Date };
