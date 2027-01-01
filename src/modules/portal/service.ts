import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { getEnv } from "@/lib/env";
import { hmacHex } from "@/lib/client-source";
import { AdminError } from "@/modules/admin/errors";
import { recordAuditEvent } from "@/modules/audit/repo";
import * as billingRepo from "@/modules/billing/repo";
import { toSummary } from "@/modules/billing/pure";
import { listPublishedReports } from "@/modules/delivery/report";
import { creativeApprovedForBooking } from "@/modules/bookings/ports";
import { blockersFor } from "@/modules/bookings/operations";
import * as bookingsRepo from "@/modules/bookings/repo";
import type { BookingStatus } from "@/modules/bookings/pure";
import { findActiveMember } from "@/modules/creatives/repo";
import { getCreativeRuntime } from "@/modules/creatives/runtime";
import { openIncidentCount } from "@/modules/inventory/incident-guard";
import { can, type MemberCapability } from "@/modules/identity/membership-policy";
import { isUuid } from "@/modules/leads/query";
import { canonicalJson, generateReference, toLeadValues } from "@/modules/leads/service";
import { claimIdempotency, completeIdempotency, findIdempotency, insertLead } from "@/modules/leads/repo";
import { IDEMPOTENCY_TTL_MS } from "@/modules/leads/types";
import { enqueueOutbox } from "@/modules/notifications/repo";
import { blockerTarget, renewalEligibility, toBookingDetailDto, toBookingSummaryDto, toPortalBlockers, type InvoiceFacts, type PlacementFacts } from "./derive";
import * as repo from "./repo";
import { parseRenewalPayload } from "./schema";
import type { PortalBlocker, PortalBookingDetail, PortalBookingSummary, PortalOrganizationChoice, PortalRenewalResult } from "./types";

/**
 * Advertiser portal read models and the renewal request (Release B7, ADR 0011). Every method takes the caller's membership claim (user id and the
 * organization the server selected for them), re-checks it against the database inside the call, and scopes every query by that organization.
 * A foreign booking and a missing booking are the same 404. Nothing here exposes a row: DTOs come from the explicit builders in derive.ts.
 */

export type MemberClaim = { userId: string; organizationId: string };
export type PortalDeps = { now?: Date; storageEnabled?: boolean };
type Options = { requestId?: string };

const LIST_LIMIT = 100;
const notFound = () => new AdminError("NOT_FOUND", "Not found.");

/** A non-member (including staff without a membership) learns nothing: 404. A member whose role lacks the capability gets 403. */
async function authorize(executor: DbExecutor, claim: MemberClaim, capability: MemberCapability): Promise<{ role: string }> {
  const userId = typeof claim?.userId === "string" ? claim.userId : "";
  const organizationId = typeof claim?.organizationId === "string" ? claim.organizationId : "";
  if (!userId || !isUuid(organizationId)) throw notFound();
  const member = await findActiveMember(executor, userId, organizationId);
  if (!member) throw notFound();
  if (!can(member.role, capability)) throw new AdminError("FORBIDDEN", "Access denied.");
  return { role: member.role };
}

// ---------------------------------------------------------------- organization chooser

/** The caller's own active memberships, for the organization chooser. Needs no organization: it lists what the caller may select. */
export async function listPortalOrganizations(db: Database, userId: string): Promise<PortalOrganizationChoice[]> {
  const rows = await repo.activeMembershipsOf(db, userId);
  return rows.map((r) => ({ id: r.id, displayName: r.displayName, role: r.role as PortalOrganizationChoice["role"] }));
}

// ---------------------------------------------------------------- derived facts

async function paymentFacts(executor: DbExecutor, bookingId: string) {
  const issued = await repo.issuedInvoice(executor, bookingId);
  if (!issued) return { issued: null, summary: null };
  const s = (await billingRepo.sumsOf(executor, [issued.id])).get(issued.id)!;
  // Verified payments minus refunds and credits only: REPORTED, REJECTED and REVERSED rows never reach the sums.
  const summary = toSummary({ totalPesewas: BigInt(issued.totalPesewas), verifiedPesewas: s.verified, adjustedPesewas: s.adjusted, awaitingVerification: s.awaiting });
  return { issued, summary };
}

async function portalBlockers(executor: DbExecutor, b: repo.OwnBookingRow, now: Date): Promise<PortalBlocker[]> {
  const status = b.status as BookingStatus;
  const target = blockerTarget(status);
  if (target) return toPortalBlockers((await blockersFor(executor, b, target, now)).map((x) => x.code), status);
  if (status === "LIVE" && (await openIncidentCount(executor, await bookingsRepo.placementIdsOf(executor, b.id))) > 0) return toPortalBlockers(["OPEN_INCIDENT"], status);
  return [];
}

type LineRows = Awaited<ReturnType<typeof repo.placementLines>>;
const toPlacementFacts = (l: LineRows[number]): PlacementFacts => ({
  title: l.title,
  area: l.area,
  format: l.format,
  startDate: l.startDate,
  endDate: l.endDate,
  quantity: l.quantity,
  widthMm: l.widthMm,
  heightMm: l.heightMm,
  resolutionWidthPx: l.resolutionWidthPx,
  resolutionHeightPx: l.resolutionHeightPx,
  orientation: l.orientation ?? null,
  creativeSpec: l.creativeSpec,
  unitRatePesewas: l.unitRatePesewas,
  mediaPesewas: l.mediaPesewas,
  productionPesewas: l.productionPesewas,
  discountPesewas: l.discountPesewas,
  taxPesewas: l.taxPesewas,
  amountPesewas: l.amountPesewas,
});

// ---------------------------------------------------------------- reads

export async function listPortalBookings(db: Database, member: MemberClaim, deps: PortalDeps = {}): Promise<PortalBookingSummary[]> {
  await authorize(db, member, "VIEW_BOOKINGS");
  const now = deps.now ?? new Date();
  const rows = await repo.listOwnBookingRows(db, member.organizationId, LIST_LIMIT);
  const lines = await repo.placementLines(db, member.organizationId, rows.map((r) => r.id));
  const out: PortalBookingSummary[] = [];
  for (const b of rows) {
    const [creative, pay, blockers] = await Promise.all([creativeApprovedForBooking(db, b.id), paymentFacts(db, b.id), portalBlockers(db, b, now)]);
    out.push(
      toBookingSummaryDto({
        id: b.id,
        reference: b.reference,
        status: b.status as BookingStatus,
        startDate: b.startDate,
        endDate: b.endDate,
        placements: lines.filter((l) => l.bookingId === b.id).map((l) => ({ title: l.title, area: l.area, format: l.format })),
        creativeApproved: creative.approved,
        paymentStatus: pay.summary?.status ?? null,
        blockers,
      }),
    );
  }
  return out;
}

export async function getPortalBooking(db: Database, member: MemberClaim, bookingId: string, deps: PortalDeps = {}): Promise<PortalBookingDetail> {
  const { role } = await authorize(db, member, "VIEW_BOOKINGS");
  if (!isUuid(bookingId)) throw notFound();
  const now = deps.now ?? new Date();
  const found = await repo.findOwnBookingRow(db, member.organizationId, bookingId);
  if (!found) throw notFound();
  const b = found.b;
  const [lines, creative, pay, blockers, versions, schedule, activatedAt, lifecycle, delivery] = await Promise.all([
    repo.placementLines(db, member.organizationId, [b.id]),
    creativeApprovedForBooking(db, b.id),
    paymentFacts(db, b.id),
    portalBlockers(db, b, now),
    repo.creativeVersionsOf(db, member.organizationId, b.id),
    bookingsRepo.findSchedule(db, b.id),
    repo.activationTime(db, b.id),
    repo.lifecycleTimes(db, b.id),
    listPublishedReports(db, member, b.id),
  ]);
  const paid = pay.summary?.status === "PAID";
  const invoice: InvoiceFacts | null =
    pay.issued && pay.summary
      ? {
          reference: pay.issued.reference,
          currency: pay.issued.currency,
          subtotalPesewas: pay.issued.subtotalPesewas,
          taxPesewas: pay.issued.taxPesewas,
          totalPesewas: pay.issued.totalPesewas,
          issuedAt: pay.issued.issuedAt,
          paymentStatus: pay.summary.status,
          netPesewas: pay.summary.netPesewas,
          outstandingPesewas: pay.summary.outstandingPesewas,
        }
      : null;
  return toBookingDetailDto({
    id: b.id,
    reference: b.reference,
    status: b.status as BookingStatus,
    startDate: b.startDate,
    endDate: b.endDate,
    quoteReference: found.quoteReference,
    agreed: { currency: found.currency, subtotalPesewas: found.subtotalPesewas, taxPesewas: found.taxPesewas, totalPesewas: found.totalPesewas },
    placements: lines.map(toPlacementFacts),
    invoice,
    operatingWindow: schedule?.operatingWindow ?? null,
    creativeApproved: creative.approved,
    blockers,
    timeline: {
      quoteAcceptedAt: found.quoteReceivedAt ?? found.quoteAcceptedAt,
      confirmedAt: b.confirmedAt,
      paymentVerifiedAt: paid && pay.issued ? await repo.lastVerifiedPaymentAt(db, pay.issued.id) : null,
      creativeApprovedAt: creative.approved ? creative.recordedAt : null,
      scheduledAt: lifecycle.get("BOOKING_SCHEDULED") ?? null,
      liveAt: activatedAt,
      completedAt: lifecycle.get("BOOKING_COMPLETED") ?? null,
      cancelledAt: b.cancelledAt,
    },
    versions,
    storageEnabled: deps.storageEnabled ?? getCreativeRuntime() !== null,
    role,
    reports: delivery.reports,
  });
}

// ---------------------------------------------------------------- renewal

export const RENEWAL_IDEMPOTENCY_SCOPE_PREFIX = "portal.renewal:";
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_\-:.]{8,128}$/;

export type RenewalOutcome = PortalRenewalResult & { replayed: boolean };

class IdempotencyLost extends Error {}

/**
 * Renewal request: creates a LEAD (source portal_renewal, linked to the booking) and nothing else. It never creates a quote, hold, reservation or booking.
 * ADVERTISER_ADMIN only, own LIVE or COMPLETED booking. The Idempotency-Key replays the stored result; a different payload under the same key is a 409.
 * A new request (different key) while an unfinished renewal lead exists for the booking fails with the typed 409 RENEWAL_ALREADY_OPEN and the open reference, so
 * concurrent requests still make one lead and the member is never told a dropped brief was received. The same key replays its stored result.
 * The owner notification is the existing LEAD_CREATED event: reference and type only, never the brief.
 */
export async function requestRenewal(db: Database, member: MemberClaim, bookingId: string, input: unknown, options: Options & { idempotencyKey: string | null }, deps: PortalDeps = {}): Promise<RenewalOutcome> {
  await authorize(db, member, "REQUEST_RENEWAL");
  if (!isUuid(bookingId)) throw notFound();
  const key = options.idempotencyKey?.trim() ?? "";
  if (!IDEMPOTENCY_KEY.test(key)) throw new AdminError("VALIDATION_ERROR", "Review the fields", { idempotencyKey: "Send an Idempotency-Key header of 8 to 128 letters, digits, or - _ : ." });
  const now = deps.now ?? new Date();
  const scope = `${RENEWAL_IDEMPOTENCY_SCOPE_PREFIX}${member.userId}`;

  const context = await db.transaction(async (tx) => {
    const ctx = await repo.renewalContext(tx, member.organizationId, bookingId);
    const account = await repo.accountOf(tx, member.userId);
    return ctx && account ? { ...ctx, account } : null;
  });
  if (!context) throw notFound();
  const parsed = parseRenewalPayload(input, {
    name: context.account.name,
    organization: context.organizationName,
    email: context.account.email,
    area: context.area,
    placementId: context.placementId,
  });
  if (!parsed.ok) throw new AdminError("VALIDATION_ERROR", "Review the fields", parsed.fields);
  const payload = parsed.data;
  const secret = getEnv().RATE_LIMIT_HMAC_SECRET ?? "portal-renewal-local";
  // Server-derived fields are fixed per booking and member, so the digest only needs the booking and what the member typed.
  const digest = hmacHex(secret, "portal-renewal", canonicalJson({ bookingId, brief: payload.brief, start: payload.type === "ADVERTISER" ? payload.preferredStart : undefined, end: payload.type === "ADVERTISER" ? payload.preferredEndExclusive : undefined }));

  const replay = (stored: { payloadHash: string; responseCode: number | null; responseJson: unknown }): RenewalOutcome => {
    if (stored.payloadHash !== digest) throw new AdminError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key was already used with a different request.");
    const data = (stored.responseJson as { data?: { reference?: string } } | null)?.data;
    if (stored.responseCode === null || !data?.reference) throw new AdminError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key is still being processed. Try again.");
    return { reference: data.reference, received: true, replayed: true };
  };

  const existing = await findIdempotency(db, scope, key, now);
  if (existing) return replay(existing);

  try {
    return await db.transaction(async (tx) => {
      await repo.lockRenewals(tx, bookingId);
      // Re-authorize and re-read inside the transaction: membership or booking state may have changed since the checks above.
      const { role } = await authorize(tx, member, "REQUEST_RENEWAL");
      const fresh = await repo.renewalContext(tx, member.organizationId, bookingId);
      if (!fresh) throw notFound();
      const eligibility = renewalEligibility(fresh.status, role);
      if (!eligibility.eligible) throw new AdminError("INVALID_TRANSITION", "A renewal can be requested for a live or completed campaign.");
      const claimId = await claimIdempotency(tx, { scope, key, payloadHash: digest, now, expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS) });
      if (!claimId) throw new IdempotencyLost();
      const open = await repo.openRenewalLead(tx, bookingId);
      // A different key while an unfinished renewal lead exists is NOT a success: the new brief is not stored, so say so (ADR 0014).
      // The key claim rolls back with this transaction, so a retry gets the same answer.
      if (open) throw new AdminError("RENEWAL_ALREADY_OPEN", "A renewal request is already open for this campaign. Keryx will contact you about it. The details you just sent were not added.", { reference: open.reference });
      const values = { ...toLeadValues(payload, fresh.area ?? undefined, now), source: "portal_renewal" as const, sourceBookingId: bookingId };
      const created = await insertLead(tx, values, generateReference);
      await enqueueOutbox(tx, { eventKey: `lead.created:${created.id}`, kind: "LEAD_CREATED", resourceId: created.id, recipientType: "STAFF" });
      await recordAuditEvent(tx, { actorType: "USER", actorId: member.userId, entityType: "lead", entityId: created.id, action: "PORTAL_RENEWAL_REQUESTED", metadata: { source: "portal_renewal", bookingId }, requestId: options.requestId });
      const reference = created.reference;
      await completeIdempotency(tx, claimId, 201, { data: { reference, received: true } });
      return { reference, received: true as const, replayed: false };
    });
  } catch (error) {
    if (error instanceof IdempotencyLost) {
      const winner = await findIdempotency(db, scope, key, now);
      if (winner) return replay(winner);
      throw new AdminError("IDEMPOTENCY_CONFLICT", "This Idempotency-Key is still being processed. Try again.");
    }
    throw error;
  }
}
