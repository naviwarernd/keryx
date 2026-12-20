import "server-only";
import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { staff, user } from "@/db/schema";
import type { StaffContext } from "@/modules/identity/access";
import { AdminError } from "./errors";

/**
 * Service-level authorization. The StaffContext from requireStaff is only a claim: this re-reads
 * the staff row and user from the database and requires an active ADMIN with a verified email.
 * Pass the transaction executor so the check and the work share one snapshot; the staff row is
 * locked FOR SHARE so a concurrent revocation waits for this transaction.
 */
export async function assertActiveAdmin(executor: DbExecutor, context: Pick<StaffContext, "userId">): Promise<void> {
  const userId = typeof context?.userId === "string" ? context.userId : "";
  if (!userId) throw new AdminError("FORBIDDEN", "Access denied.");
  const [row] = await executor
    .select({ userId: staff.userId })
    .from(staff)
    .innerJoin(user, eq(user.id, staff.userId))
    .where(and(eq(staff.userId, userId), eq(staff.role, "ADMIN"), eq(staff.active, true), eq(user.emailVerified, true)))
    .limit(1)
    .for("share", { of: staff });
  if (!row) throw new AdminError("FORBIDDEN", "Access denied.");
}
