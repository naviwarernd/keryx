export type PortalErrorCode = "UNAUTHENTICATED" | "FORBIDDEN" | "NOT_FOUND" | "INVITATION_INVALID";

const STATUS: Record<PortalErrorCode, number> = { UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, INVITATION_INVALID: 404 };

/**
 * Uniform, client-safe failure for portal and invitation endpoints. INVITATION_INVALID covers unknown,
 * expired, used, revoked, wrong-email and inactive-organization cases with one status and one message,
 * so a caller cannot learn which invitations exist.
 */
export class PortalError extends Error {
  readonly status: number;
  constructor(readonly code: PortalErrorCode) {
    super(code === "INVITATION_INVALID" ? "This invitation is not valid." : code === "NOT_FOUND" ? "Not found." : "Access denied.");
    this.name = "PortalError";
    this.status = STATUS[code];
  }
}
