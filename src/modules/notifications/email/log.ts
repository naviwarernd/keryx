import "server-only";
import { createHash } from "node:crypto";
import { TestAdapterInProductionError } from "@/lib/adapters";
import { logEvent, type LogSink } from "@/lib/logger";
import type { EmailAdapter, EmailMessage } from "./types";

/**
 * Development and test adapter. Sends nothing and makes no network call. Logs only that a send
 * happened (redacted structured log, no recipient, no subject, no body) and returns a
 * deterministic fake id derived from the idempotency key.
 */
export class LogEmailAdapter implements EmailAdapter {
  readonly kind = "log" as const;

  constructor(
    appEnv: string,
    private readonly sink?: LogSink,
  ) {
    if (appEnv === "production") throw new TestAdapterInProductionError("email log");
  }

  async send(message: EmailMessage): Promise<{ id: string }> {
    const id = `log_${createHash("sha256").update(message.idempotencyKey).digest("hex").slice(0, 16)}`;
    logEvent("info", "email logged, not sent", { event: "email.log_adapter", code: "LOGGED" }, this.sink);
    return { id };
  }
}
