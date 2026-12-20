import { and, eq, ne, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { staff, user } from "@/db/schema";
import { recordAuditEvent } from "@/modules/audit/repo";

export type BootstrapIdentity = { userId: string; email?: undefined } | { email: string; userId?: undefined };

export type BootstrapResult = { outcome: "CREATED" | "ALREADY_ADMIN"; userId: string };

export class BootstrapError extends Error {
  constructor(
    readonly code: "NO_IDENTITY" | "USER_NOT_FOUND" | "EMAIL_UNVERIFIED" | "OTHER_ADMIN_EXISTS" | "STAFF_RECORD_CONFLICT",
    message: string,
  ) {
    super(message);
    this.name = "BootstrapError";
  }
}

/**
 * Grants the initial ADMIN to one verified, existing user. Owner-run only (scripts/bootstrap-admin.ts);
 * there is no HTTP entry point. Idempotent for the same user, and refuses when a different ADMIN
 * exists (active or not) so it can never be used to add or replace administrators.
 */
export async function bootstrapAdmin(db: Database, identity: BootstrapIdentity): Promise<BootstrapResult> {
  const userId = identity.userId?.trim();
  const email = identity.email?.trim().toLowerCase();
  if (!userId && !email) throw new BootstrapError("NO_IDENTITY", "An explicit --user-id or --email is required.");

  return db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(user)
      .where(userId ? eq(user.id, userId) : eq(user.email, email as string))
      .limit(1);
    if (!found) throw new BootstrapError("USER_NOT_FOUND", "No such user. The owner must sign in with Google first.");
    if (!found.emailVerified) throw new BootstrapError("EMAIL_UNVERIFIED", "The user's email is not verified.");

    // Serialize concurrent bootstraps so two different users cannot both become the first ADMIN.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('keryx.staff.bootstrap'))`);
    const others = await tx
      .select({ userId: staff.userId })
      .from(staff)
      .where(and(eq(staff.role, "ADMIN"), ne(staff.userId, found.id)))
      .limit(1);
    if (others.length > 0) throw new BootstrapError("OTHER_ADMIN_EXISTS", "A different ADMIN already exists. Refusing.");

    const [existing] = await tx.select().from(staff).where(eq(staff.userId, found.id)).limit(1);
    if (existing) {
      if (existing.role === "ADMIN" && existing.active) return { outcome: "ALREADY_ADMIN" as const, userId: found.id };
      throw new BootstrapError("STAFF_RECORD_CONFLICT", "A staff record exists but is not an active ADMIN. Reactivation is a separate reviewed action.");
    }

    await tx.insert(staff).values({ userId: found.id, role: "ADMIN", active: true, createdBy: found.id });
    await recordAuditEvent(tx, {
      actorType: "SYSTEM",
      entityType: "staff",
      entityId: found.id,
      action: "STAFF_BOOTSTRAP_ADMIN",
      metadata: { role: "ADMIN", via: "bootstrap-script" },
    });
    return { outcome: "CREATED" as const, userId: found.id };
  });
}
