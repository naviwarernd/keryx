export type AdminErrorCode = "FORBIDDEN" | "NOT_FOUND" | "VERSION_CONFLICT" | "INVALID_TRANSITION" | "VALIDATION_ERROR" | "NOT_RETRYABLE" | "PUBLISH_BLOCKED" | "INVENTORY_BLOCKED" | "RESERVATION_CONFLICT" | "AVAILABILITY_CONFLICT" | "HOLD_REQUIRED" | "IDEMPOTENCY_CONFLICT" | "DUPLICATE_PAYMENT" | "REFUND_EXCEEDS_NET" | "TRANSITION_BLOCKED" | "STORAGE_DISABLED" | "RENEWAL_ALREADY_OPEN";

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
  AVAILABILITY_CONFLICT: 409,
  HOLD_REQUIRED: 409,
  IDEMPOTENCY_CONFLICT: 409,
  DUPLICATE_PAYMENT: 409,
  REFUND_EXCEEDS_NET: 409,
  TRANSITION_BLOCKED: 409,
  STORAGE_DISABLED: 503,
  RENEWAL_ALREADY_OPEN: 409,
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
