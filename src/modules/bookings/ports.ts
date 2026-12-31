import "server-only";
import { and, desc, eq } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { bookingGateRecord } from "@/db/schema";
import { getCreativeStorageMode, type ResolvedCreativeStorageMode } from "@/lib/env";
import { bookingCreativeGate } from "@/modules/creatives/repo";
import { hasPublishedReport } from "@/modules/delivery/repo";
import type { GatePortDto } from "./types";

/**
 * Ports for the two gates (Release B5, creative gate replaced in B6).
 *
 *  - creativeApprovedForBooking: with CREATIVE_STORAGE_MODE=off (the default) the creative module is unavailable and the port BLOCKS scheduling and
 *    going live; the only way through is the audited manual record (deprecated, ADR 0010). With the mode on, the gate passes only when every booking
 *    line has a current APPROVED creative_version whose asset is VERIFIED, and manual records are ignored and refused, so they cannot bypass it.
 *  - reportEvidenceForBooking (B9, ADR 0012): completion passes when a PUBLISHED delivery report spans the whole contract and states at least one figure, OR an admin recorded the
 *    audited exception with a reason. The exception stays available because a real CMS may not produce usable logs. Otherwise completion is blocked.
 */
export const REPORT_MODULE_AVAILABLE = true;
/** Deprecated: the manual creative record exists only while creative storage is off. */
export const manualCreativeRecordAllowed = (mode: ResolvedCreativeStorageMode = getCreativeStorageMode()): boolean => mode === "off";
/** The audited exception is kept after B9 on purpose (docs/04: no logs is a real outcome). It needs a reason and is audited like every gate record. */
export const reportExceptionAllowed = (): boolean => true;

async function latest(executor: DbExecutor, bookingId: string, gate: "CREATIVE_APPROVED" | "REPORT_EVIDENCE") {
  const [row] = await executor
    .select({ createdAt: bookingGateRecord.createdAt })
    .from(bookingGateRecord)
    .where(and(eq(bookingGateRecord.bookingId, bookingId), eq(bookingGateRecord.gate, gate)))
    .orderBy(desc(bookingGateRecord.createdAt), desc(bookingGateRecord.id))
    .limit(1);
  return row ?? null;
}

export async function creativeApprovedForBooking(executor: DbExecutor, bookingId: string, mode: ResolvedCreativeStorageMode = getCreativeStorageMode()): Promise<GatePortDto> {
  if (mode !== "off") {
    const gate = await bookingCreativeGate(executor, bookingId);
    if (gate.covered) return { approved: true, source: "MODULE", message: "Every booking line has an approved, verified creative.", recordedAt: gate.recordedAt };
    return {
      approved: false,
      source: "NONE",
      message: gate.totalLines === 0 ? "The booking has no lines to cover." : `${gate.coveredLines} of ${gate.totalLines} booking lines have an approved, verified creative. Approve a creative in the creative review queue.`,
      recordedAt: null,
    };
  }
  const rec = await latest(executor, bookingId, "CREATIVE_APPROVED");
  if (rec) return { approved: true, source: "MANUAL_RECORD", message: "Creative approved (manual record by an admin, with a reason). Deprecated: manual records stop working once creative storage is enabled.", recordedAt: rec.createdAt };
  return { approved: false, source: "NONE", message: "Creative module not yet available. Scheduling is blocked until an admin records creative approval manually.", recordedAt: null };
}

export async function reportEvidenceForBooking(executor: DbExecutor, bookingId: string): Promise<GatePortDto> {
  const published = await hasPublishedReport(executor, bookingId);
  if (published) return { approved: true, source: "MODULE", message: "A delivery report covering the whole contract period is published for this booking.", recordedAt: published.publishedAt };
  const rec = await latest(executor, bookingId, "REPORT_EVIDENCE");
  if (rec) return { approved: true, source: "EXCEPTION", message: "Report or evidence exception recorded by an admin, with a reason.", recordedAt: rec.createdAt };
  return { approved: false, source: "NONE", message: "No published delivery report covers the whole contract period with at least one figure. Publish one, or an admin can record an exception with a reason.", recordedAt: null };
}
