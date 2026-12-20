import { parseArgs } from "node:util";
import { BootstrapError, type BootstrapIdentity } from "./bootstrap";

/** Requires exactly one explicit identity flag. No default, no "first user" guessing. */
export function parseBootstrapArgs(argv: string[]): BootstrapIdentity {
  const { values } = parseArgs({ args: argv, options: { "user-id": { type: "string" }, email: { type: "string" } }, strict: true });
  const userId = values["user-id"]?.trim();
  const email = values.email?.trim();
  if (userId && email) throw new BootstrapError("NO_IDENTITY", "Pass only one of --user-id or --email.");
  if (userId) return { userId };
  if (email) return { email };
  throw new BootstrapError("NO_IDENTITY", "An explicit --user-id or --email is required.");
}
