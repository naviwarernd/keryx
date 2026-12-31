import "server-only";
import { and, desc, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookingGateRecord } from "@/db/schema";
import type { GatePortDto } from "./types";

/**
 * Ports for the two gates whose owning modules do not exist yet (Release B5).
 *
 *  - creativeApprovedForBooking: the creative module arrives in B6. Until then the port reports "creative module not yet available" and BLOCKS
 *    scheduling and going live. The only way through is an admin recording "creative approved (manual record)" with a mandatory reason; the
 *    record is append-only and audited. Never silent: the source of the pass is always visible in the result.
 *  - reportEvidenceForBooking: report and evidence arrive in B9. Same shape: blocks completion by default; an admin can record an exception with a reason.
 *
 * When B6 or B9 ships, flip the availability constant, make the port read the real approval, and the manual record is refused
 * (`manualCreativeRecordAllowed`) so it cannot be used to bypass the real gate.
 */
export const CREATIVE_MODULE_AVAILABLE = false;
export const REPORT_MODULE_AVAILABLE = false;
export const manualCreativeRecordAllowed = (): boolean => !CREATIVE_MODULE_AVAILABLE;
export const reportExceptionAllowed = (): boolean => !REPORT_MODULE_AVAILABLE;

async function latest(executor: DbExecutor, bookingId: string, gate: "CREATIVE_APPROVED" | "REPORT_EVIDENCE") {
  const [row] = await executor
    .select({ createdAt: bookingGateRecord.createdAt })
    .from(bookingGateRecord)
    .where(and(eq(bookingGateRecord.bookingId, bookingId), eq(bookingGateRecord.gate, gate)))
    .orderBy(desc(bookingGateRecord.createdAt), desc(bookingGateRecord.id))
    .limit(1);
  return row ?? null;
}

export async function creativeApprovedForBooking(executor: DbExecutor, bookingId: string): Promise<GatePortDto> {
  const rec = await latest(executor, bookingId, "CREATIVE_APPROVED");
  if (rec) return { approved: true, source: "MANUAL_RECORD", message: "Creative approved (manual record by an admin, with a reason).", recordedAt: rec.createdAt };
  return { approved: false, source: "NONE", message: "Creative module not yet available. Scheduling is blocked until an admin records creative approval manually.", recordedAt: null };
}

export async function reportEvidenceForBooking(executor: DbExecutor, bookingId: string): Promise<GatePortDto> {
  const rec = await latest(executor, bookingId, "REPORT_EVIDENCE");
  if (rec) return { approved: true, source: "EXCEPTION", message: "Report or evidence exception recorded by an admin, with a reason.", recordedAt: rec.createdAt };
  return { approved: false, source: "NONE", message: "Reporting module not yet available. Completion is blocked until an admin records an exception.", recordedAt: null };
}
