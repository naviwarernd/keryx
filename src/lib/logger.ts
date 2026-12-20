import "server-only";

/**
 * Structured, redacted JSON logs. Only primitive values are emitted, and any key that could carry
 * personal data or a secret is dropped. Callers pass codes, ids and counts, never request bodies.
 */

const REDACTED_KEY = /email|phone|name|token|secret|password|authorization|cookie|ip$|address|brief|organi[sz]ation|payload|body|hmac|key/i;
const ALLOWED_KEYS = new Set(["requestId", "status", "code", "event", "errorName", "durationMs", "count", "reference"]);

export type LogFields = Record<string, string | number | boolean | undefined>;

export function redactFields(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (!ALLOWED_KEYS.has(key) && REDACTED_KEY.test(key)) continue;
    out[key] = typeof value === "string" ? value.slice(0, 200) : value;
  }
  return out;
}

export type LogSink = (line: string) => void;

export function logEvent(level: "info" | "warn" | "error", message: string, fields: LogFields = {}, sink?: LogSink): void {
  const line = JSON.stringify({ level, message, time: new Date().toISOString(), ...redactFields(fields) });
  if (sink) sink(line);
  else if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}
