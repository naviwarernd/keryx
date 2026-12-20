import "server-only";
import { EmailSendError, type EmailAdapter, type EmailMessage } from "./types";

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
export const RESEND_TIMEOUT_MS = 10_000;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Maps an HTTP status to a safe code. Provider response bodies are never read into errors. */
export function mapResendStatus(status: number): EmailSendError {
  if (status === 401 || status === 403) return new EmailSendError("PROVIDER_AUTH");
  if (status === 429) return new EmailSendError("PROVIDER_RATE_LIMITED");
  if (status === 409) return new EmailSendError("PROVIDER_CONFLICT");
  if (status === 400 || status === 422) return new EmailSendError("PROVIDER_REJECTED", true);
  if (status >= 500) return new EmailSendError("PROVIDER_ERROR");
  return new EmailSendError("PROVIDER_ERROR");
}

async function readErrorName(response: Response): Promise<string | null> {
  try {
    const name = ((await response.json()) as { name?: unknown }).name;
    return typeof name === "string" ? name : null;
  } catch {
    return null;
  }
}

/**
 * Resend over plain fetch (ADR 0003). One endpoint, the `Idempotency-Key` header carries the outbox
 * event_key so a retry after an ambiguous failure cannot deliver twice.
 */
export class ResendEmailAdapter implements EmailAdapter {
  readonly kind = "resend" as const;

  constructor(
    private readonly config: { apiKey: string; from: string },
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly timeoutMs: number = RESEND_TIMEOUT_MS,
  ) {}

  async send(message: EmailMessage): Promise<{ id: string }> {
    let response: Response;
    try {
      response = await this.fetchImpl(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": message.idempotencyKey,
        },
        body: JSON.stringify({
          from: this.config.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
        cache: "no-store",
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      throw new EmailSendError(name === "TimeoutError" || name === "AbortError" ? "PROVIDER_TIMEOUT" : "PROVIDER_NETWORK");
    }
    if (!response.ok) {
      // Resend documents two 409s. A key reused with a different payload (invalid_idempotent_request)
      // fails identically every time, so it is permanent. A concurrent request with the same key is transient.
      // Only a fixed error name is read from the body, never stored or logged.
      if (response.status === 409 && (await readErrorName(response)) === "invalid_idempotent_request") {
        throw new EmailSendError("PROVIDER_CONFLICT", true);
      }
      throw mapResendStatus(response.status);
    }
    let id: unknown;
    try {
      id = ((await response.json()) as { id?: unknown }).id;
    } catch {
      throw new EmailSendError("PROVIDER_ERROR");
    }
    if (typeof id !== "string" || id.length === 0 || id.length > 100) throw new EmailSendError("PROVIDER_ERROR");
    return { id };
  }
}
