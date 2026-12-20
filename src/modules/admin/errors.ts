export type AdminErrorCode = "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" | "INVALID_TRANSITION" | "VALIDATION_ERROR" | "NOT_RETRYABLE" | "PUBLISH_BLOCKED" | "INVENTORY_BLOCKED" | "RESERVATION_CONFLICT";

const STATUS: Record<AdminErrorCode, number> = {
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  INVALID_TRANSITION: 422,
  VALIDATION_ERROR: 422,
  NOT_RETRYABLE: 409,
  PUBLISH_BLOCKED: 409,
  INVENTORY_BLOCKED: 409,
  RESERVATION_CONFLICT: 409,
};

/** Typed, client-safe failure from an admin service. Messages never carry data or SQL. */
export class AdminError extends Error {
  readonly status: number;
  constructor(
    readonly code: AdminErrorCode,
    message: string,
    readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "AdminError";
    this.status = STATUS[code];
  }
}
