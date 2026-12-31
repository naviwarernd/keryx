import "server-only";
import type { Database } from "@/db/client";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import * as bookingsRepo from "@/modules/bookings/repo";
import { checkDeclaration, generateStorageKey, inspectImage, sha256Equal, sha256Hex } from "@/modules/creatives/pure";
import { getCreativeRuntime, type CreativeRuntime } from "@/modules/creatives/runtime";
import { ALLOWED_CREATIVE_MIMES, MAX_CREATIVE_IMAGE_BYTES, type CreativeMime } from "@/modules/creatives/types";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import * as repo from "./repo";
import { evidenceUploadTokenSchema, recordEvidenceSchema, reviewEvidenceSchema } from "./schema";
import { CLOCK_SKEW_TOLERANCE_MS, EVIDENCE_LABELS, type EvidenceDto } from "./types";

/**
 * Wall evidence (Release B9, ADR 0012). A dated photo of a wall placement at one of three moments (posted, inspected, removed). The photo is a
 * private EVIDENCE file_asset that goes through the B6 pipeline (declared type and size, magic bytes, real dimensions, sha256, scan) and must end
 * VERIFIED. Evidence is only recorded for wall lines of LIVE, SCHEDULED or COMPLETED bookings. PENDING evidence is reviewed once: ACCEPTED
 * (stored APPROVED) or REJECTED with a reason. Both are final in the database (trigger); a correction is a new record.
 * No portal user can upload or read evidence files: assets have no organization, so every portal asset path misses them.
 */

type Ctx = Pick<StaffContext, "userId">;
type Options = { requestId?: string };
export type EvidenceDeps = { now?: Date; runtime?: CreativeRuntime | null; uploadTokenTtlSeconds?: number };

const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const notFound = (what = "Not found.") => new AdminError("NOT_FOUND", what);
const STALE = "This evidence changed since you loaded it. Reload and try again.";
/** Evidence tokens are scoped to the asset and key; the store API wants an organization id, and evidence belongs to none. */
export const EVIDENCE_TOKEN_SCOPE = "00000000-0000-0000-0000-000000000000";
const RECORDABLE_STATUSES = new Set(["LIVE", "SCHEDULED", "COMPLETED"]);

function runtimeOf(deps: EvidenceDeps): CreativeRuntime {
  const runtime = deps.runtime === undefined ? getCreativeRuntime() : deps.runtime;
  if (!runtime) throw new AdminError("STORAGE_DISABLED", "Evidence upload is not enabled.");
  return runtime;
}

export function toEvidenceDto(e: repo.EvidenceRow): EvidenceDto {
  return { id: e.id, bookingLineId: e.bookingLineId, kind: e.kind, capturedAt: e.capturedAt, locationVerificationMethod: e.locationVerificationMethod, status: e.status, statusLabel: EVIDENCE_LABELS[e.status], rejectionReason: e.rejectionReason, reviewedAt: e.reviewedAt, rightsAckAt: e.rightsAckAt, fileAssetId: e.fileAssetId, version: e.version, createdAt: e.createdAt };
}

async function lockedWallLine(tx: Parameters<typeof bookingsRepo.lockBookingRow>[0], bookingId: string, lineId: string) {
  const b = await bookingsRepo.lockBookingRow(tx, bookingId);
  if (!b) throw notFound("Booking not found.");
  if (!RECORDABLE_STATUSES.has(b.status)) throw new AdminError("INVALID_TRANSITION", `Evidence cannot be recorded for a ${b.status.toLowerCase()} booking.`);
  const line = await repo.lineOfBooking(tx, bookingId, lineId);
  if (!line) throw notFound("Booking line not found.");
  if (line.format !== "WALL") throw invalid({ bookingLineId: "Evidence is recorded for wall placements only. Screen delivery comes from log imports." });
  return { booking: b, line };
}

export type EvidenceUploadDto = { assetId: string; storageKey: string; token: string; expiresAt: Date; maxBytes: number; mime: CreativeMime };

/** Step 1: creates the UPLOADING evidence asset (opaque key, no organization) and a short-lived direct-upload token. */
export async function requestEvidenceUpload(db: Database, ctx: Ctx, bookingId: string, input: unknown, options: Options = {}, deps: EvidenceDeps = {}): Promise<EvidenceUploadDto> {
  const parsed = evidenceUploadTokenSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(bookingId)) throw notFound("Booking not found.");
  const runtime = runtimeOf(deps);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const declared = checkDeclaration(parsed.data.mime, parsed.data.sizeBytes);
  if (!declared.ok) throw invalid({ mime: declared.reason === "UNSUPPORTED_TYPE" ? "Only JPEG and PNG images are accepted." : "Enter a file size between 1 byte and 10 MB." });
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    await lockedWallLine(tx, bookingId, parsed.data.bookingLineId);
    const asset = await repo.insertAsset(tx, { organizationId: null, category: "EVIDENCE", storageKey: generateStorageKey(), mime: declared.mime, sizeBytes: parsed.data.sizeBytes, createdBy: ctx.userId, bookingId, bookingLineId: parsed.data.bookingLineId });
    const target = await runtime.store.createUploadTarget({ assetId: asset.id, organizationId: EVIDENCE_TOKEN_SCOPE, storageKey: asset.storageKey, mime: declared.mime, maxBytes: MAX_CREATIVE_IMAGE_BYTES, now, ttlSeconds: deps.uploadTokenTtlSeconds ?? 600 });
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "file_asset", entityId: asset.id, action: "EVIDENCE_UPLOAD_REQUESTED", metadata: { mime: declared.mime, sizeBytes: parsed.data.sizeBytes }, requestId: options.requestId });
    return { assetId: asset.id, storageKey: asset.storageKey, token: target.token, expiresAt: target.expiresAt, maxBytes: MAX_CREATIVE_IMAGE_BYTES, mime: declared.mime };
  });
}

const REJECT_MESSAGES: Record<string, string> = {
  EMPTY: "The file is empty.",
  TOO_LARGE: "The file is larger than the 10 MB limit.",
  UNSUPPORTED_TYPE: "Only JPEG and PNG images are accepted.",
  MIME_MISMATCH: "The file content does not match the declared type.",
  MALFORMED: "The file is not a valid image.",
  TRUNCATED: "The image file is incomplete.",
  TRAILING_DATA: "The image file contains unexpected extra data.",
  DIMENSIONS_INVALID: "The image dimensions are not valid.",
  DIMENSIONS_TOO_LARGE: "The image dimensions are too large.",
  ACTIVE_CONTENT: "The file contains active content and cannot be accepted.",
  SIZE_MISMATCH: "The uploaded size differs from the declared size.",
  INFECTED: "The file did not pass the security scan.",
  SCAN_ERROR: "The security scan could not complete, so the file was refused.",
  SCAN_NOT_CONFIGURED: "No malware scanner is configured, so the photo cannot be accepted as evidence.",
};

type Completion = { kind: "evidence"; row: repo.EvidenceRow } | { kind: "rejected"; reason: string } | { kind: "missing" };

/** Step 2: verifies the uploaded photo and creates the PENDING evidence record. Idempotent per asset. */
export async function recordEvidence(db: Database, ctx: Ctx, bookingId: string, input: unknown, options: Options = {}, deps: EvidenceDeps = {}): Promise<EvidenceDto> {
  const parsed = recordEvidenceSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(bookingId)) throw notFound("Booking not found.");
  const runtime = runtimeOf(deps);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  const capturedAt = new Date(d.capturedAt);
  if (capturedAt.getTime() > now.getTime() + CLOCK_SKEW_TOLERANCE_MS) throw invalid({ capturedAt: "The capture time cannot be in the future" });
  const outcome = await db.transaction(async (tx): Promise<Completion> => {
    await assertActiveAdmin(tx, ctx);
    await lockedWallLine(tx, bookingId, d.bookingLineId);
    const asset = await repo.lockEvidenceAsset(tx, d.assetId);
    if (!asset || asset.bookingId !== bookingId || asset.bookingLineId !== d.bookingLineId) throw notFound();
    if (asset.status !== "UPLOADING") {
      const existing = await repo.evidenceOfAsset(tx, asset.id);
      if (existing) return { kind: "evidence", row: existing };
      throw notFound();
    }
    const reject = async (reason: string, scan?: { status: "INFECTED" | "ERROR"; engine: string }): Promise<Completion> => {
      await runtime.store.delete(asset.storageKey);
      await repo.updateAsset(tx, asset.id, { status: "REJECTED", ...(scan ? { scanStatus: scan.status, scannedAt: now, scanEngine: scan.engine } : {}) });
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "file_asset", entityId: asset.id, action: "EVIDENCE_UPLOAD_REJECTED", metadata: { reason }, requestId: options.requestId });
      return { kind: "rejected", reason };
    };
    const head = await runtime.store.head(asset.storageKey);
    if (!head) return { kind: "missing" };
    if (head.sizeBytes > MAX_CREATIVE_IMAGE_BYTES) return reject("TOO_LARGE");
    if (head.sizeBytes !== asset.sizeBytes) return reject("SIZE_MISMATCH");
    const bytes = await runtime.store.read(asset.storageKey, MAX_CREATIVE_IMAGE_BYTES);
    if (!bytes) return reject("TOO_LARGE");
    const inspection = inspectImage(bytes, asset.mime);
    if (!inspection.ok) return reject(inspection.reason);
    const scan = await runtime.scanner.scan(bytes);
    if (scan.status === "INFECTED") return reject("INFECTED", { status: "INFECTED", engine: scan.engine });
    if (scan.status === "ERROR") return reject("SCAN_ERROR", { status: "ERROR", engine: scan.engine });
    if (scan.status !== "CLEAN") {
      // Only VERIFIED photos become evidence. No scanner means it waits in quarantine; there is no override path for evidence.
      await repo.updateAsset(tx, asset.id, { status: "QUARANTINED", sha256: sha256Hex(bytes), scanStatus: "NOT_SCANNED", scanEngine: scan.engine });
      return { kind: "rejected", reason: "SCAN_NOT_CONFIGURED" };
    }
    await repo.updateAsset(tx, asset.id, { sha256: sha256Hex(bytes), mime: inspection.mime, sizeBytes: bytes.length, status: "VERIFIED", verifiedAt: now, scanStatus: "CLEAN", scannedAt: now, scanEngine: scan.engine });
    const row = await repo.insertEvidence(tx, { bookingLineId: d.bookingLineId, fileAssetId: asset.id, kind: d.kind, capturedAt, locationVerificationMethod: d.locationVerificationMethod, rightsAckAt: now, createdBy: ctx.userId });
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "evidence", entityId: row.id, action: "EVIDENCE_RECORDED", metadata: { kind: d.kind, bookingLineId: d.bookingLineId, method: d.locationVerificationMethod, rightsAcknowledged: true }, requestId: options.requestId });
    return { kind: "evidence", row };
  });
  if (outcome.kind === "missing") throw invalid({ file: "No uploaded file was found. Upload the photo with the token first." });
  if (outcome.kind === "rejected") throw invalid({ file: REJECT_MESSAGES[outcome.reason] ?? "The file was not accepted." });
  return toEvidenceDto(outcome.row);
}

/** Accept or reject one PENDING evidence record. Accepted evidence is immutable; a mistake is corrected with a new record. */
export async function reviewEvidence(db: Database, ctx: Ctx, evidenceId: string, input: unknown, options: Options = {}, deps: EvidenceDeps = {}): Promise<EvidenceDto> {
  const parsed = reviewEvidenceSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(evidenceId)) throw notFound("Evidence not found.");
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const e = await repo.lockEvidence(tx, evidenceId);
    if (!e) throw notFound("Evidence not found.");
    if (e.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (e.status !== "PENDING") throw new AdminError("INVALID_TRANSITION", `This evidence is already ${e.status === "APPROVED" ? "accepted" : "rejected"} and cannot change. Record a new evidence item to correct it.`);
    const row = await repo.updateEvidence(tx, e.id, e.version, d.decision === "ACCEPT" ? { status: "APPROVED", reviewedBy: ctx.userId, reviewedAt: now } : { status: "REJECTED", reviewedBy: ctx.userId, reviewedAt: now, rejectionReason: d.reason });
    if (!row) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "evidence", entityId: row.id, action: d.decision === "ACCEPT" ? "EVIDENCE_ACCEPTED" : "EVIDENCE_REJECTED", metadata: { kind: row.kind, reasonGiven: d.decision === "REJECT", version: row.version }, requestId: options.requestId });
    return toEvidenceDto(row);
  });
}

export type ServedEvidence = { bytes: Uint8Array; mime: CreativeMime; assetId: string };

/** Staff-only download of a VERIFIED evidence photo, with a sha256 re-check. */
export async function readEvidenceFile(db: Database, ctx: Ctx, evidenceId: string, options: Options = {}, deps: EvidenceDeps = {}): Promise<ServedEvidence> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(evidenceId)) throw notFound();
  const runtime = runtimeOf(deps);
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const e = await repo.findEvidence(tx, evidenceId);
    const asset = e ? await repo.findAsset(tx, e.fileAssetId) : null;
    const mime = asset && (ALLOWED_CREATIVE_MIMES as readonly string[]).includes(asset.mime) ? (asset.mime as CreativeMime) : null;
    if (!asset || !mime || asset.category !== "EVIDENCE" || asset.status !== "VERIFIED" || asset.access !== "PRIVATE" || !asset.sha256) throw notFound();
    const bytes = await runtime.store.read(asset.storageKey, MAX_CREATIVE_IMAGE_BYTES);
    if (!bytes || !sha256Equal(sha256Hex(bytes), asset.sha256)) throw notFound();
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "file_asset", entityId: asset.id, action: "EVIDENCE_DOWNLOADED", metadata: { via: "staff" }, requestId: options.requestId });
    return { bytes, mime, assetId: asset.id };
  });
}
