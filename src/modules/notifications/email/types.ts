/** Provider-neutral email contract. Adapters never expose provider messages, only safe codes. */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Stable per outbox row (its event_key). Lets the provider drop duplicate sends. */
  idempotencyKey: string;
}

export interface EmailAdapter {
  readonly kind: "log" | "resend";
  send(message: EmailMessage): Promise<{ id: string }>;
}

/** Safe, bounded error codes. These are the only error text stored in `outbox.last_error_code`. */
export const EMAIL_ERROR_CODES = [
  "PROVIDER_TIMEOUT",
  "PROVIDER_NETWORK",
  "PROVIDER_AUTH",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_CONFLICT",
  "PROVIDER_REJECTED",
  "PROVIDER_ERROR",
  "NO_RECIPIENT",
  "LEASE_EXPIRED",
  "UNKNOWN_ERROR",
] as const;
export type EmailErrorCode = (typeof EMAIL_ERROR_CODES)[number];

export class EmailSendError extends Error {
  constructor(
    readonly code: EmailErrorCode,
    /** A permanent error (the provider will never accept this message) is not retried. */
    readonly permanent = false,
  ) {
    super(code);
    this.name = "EmailSendError";
  }
}
