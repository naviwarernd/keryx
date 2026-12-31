import "server-only";
import type { Database, DbExecutor } from "@/db/client";
import { creativeApproveRequiresDifferentStaff } from "@/lib/env";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import { can, type MemberCapability } from "@/modules/identity/membership-policy";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { quoteZodFields } from "@/modules/quotes/schema";
import { checkDeclaration, generateStorageKey, inspectImage, isRetentionElapsed, isUploadableBookingStatus, retentionDeadline, sha256Equal, sha256Hex } from "./pure";
import * as repo from "./repo";
import { getCreativeConfig, getCreativeRuntime, type CreativeConfig, type CreativeRuntime } from "./runtime";
import { completeUploadRequestSchema, listCreativesSchema, purgeRequestSchema, reviewRequestSchema, scanOverrideRequestSchema, uploadTokenRequestSchema } from "./schema";
import { ALLOWED_CREATIVE_MIMES, MAX_CREATIVE_IMAGE_BYTES, RIGHTS_ACK_TEXT_VERSION, type CreativeMime, type ImageRejectReason } from "./types";

/**
 * Creative storage service (Release B6, ADR 0010). Portal methods take the caller's own membership claim and re-check it inside the
 * transaction; admin methods re-check the staff row. Every state change writes a PII-free audit row in the same transaction.
 * No method accepts a filename or a client storage key. Bytes only leave through readOwnAsset / readAssetForStaff, only for VERIFIED assets.
 */

export type MemberClaim = { userId: string; organizationId: string };
export type CreativeDeps = { now?: Date; runtime?: CreativeRuntime | null; config?: CreativeConfig; requireDifferentApprover?: boolean };
type Options = { requestId?: string };
type Staff = Pick<StaffContext, "userId">;

const notFound = (what = "Not found.") => new AdminError("NOT_FOUND", what);
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);
const STALE = "This creative changed since you loaded it. Reload and try again.";

function runtimeOf(deps: CreativeDeps): CreativeRuntime {
  const runtime = deps.runtime === undefined ? getCreativeRuntime() : deps.runtime;
  if (!runtime) throw new AdminError("STORAGE_DISABLED", "Creative upload is not enabled.");
  return runtime;
}

async function assertMember(executor: DbExecutor, claim: MemberClaim, capability: MemberCapability): Promise<void> {
  const userId = typeof claim?.userId === "string" ? claim.userId : "";
  const organizationId = typeof claim?.organizationId === "string" ? claim.organizationId : "";
  if (!userId || !isUuid(organizationId)) throw notFound();
  const member = await repo.findActiveMember(executor, userId, organizationId);
  // A non-member (including staff without a membership) learns nothing: 404, like a foreign organization.
  if (!member) throw notFound();
  if (!can(member.role, capability)) throw new AdminError("FORBIDDEN", "Access denied.");
}

const REJECT_MESSAGES: Record<ImageRejectReason | "SIZE_MISMATCH" | "INFECTED" | "SCAN_ERROR", string> = {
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
};

export type CreativeVersionDto = {
  id: string;
  bookingId: string;
  bookingLineId: string | null;
  versionNo: number;
  status: string;
  fileAssetId: string;
  mime: string;
  widthPx: number | null;
  heightPx: number | null;
  sha256: string;
  assetStatus: string;
  scanStatus: string;
  scanOverridden: boolean;
  rightsAckAt: Date | null;
  rejectionReason: string | null;
  decisionAt: Date | null;
  version: number;
  createdAt: Date;
};
export type StaffCreativeDto = CreativeVersionDto & { regulatoryClearanceRef: string | null; bookingReference?: string };

function toDto(v: repo.VersionRow, a: repo.AssetRow): CreativeVersionDto {
  return {
    id: v.id,
    bookingId: v.bookingId,
    bookingLineId: v.bookingLineId,
    versionNo: v.versionNo,
    status: v.status,
    fileAssetId: v.fileAssetId,
    mime: v.mime,
    widthPx: v.widthPx,
    heightPx: v.heightPx,
    sha256: v.sha256,
    assetStatus: a.status,
    scanStatus: a.scanStatus,
    scanOverridden: a.scanOverrideAt !== null,
    rightsAckAt: v.rightsAckAt,
    rejectionReason: v.rejectionReason,
    decisionAt: v.decisionAt,
    version: v.version,
    createdAt: v.createdAt,
  };
}
const toStaffDto = (v: repo.VersionRow, a: repo.AssetRow): StaffCreativeDto => ({ ...toDto(v, a), regulatoryClearanceRef: v.regulatoryClearanceRef });

// ---------------------------------------------------------------- portal: upload token

export type UploadTokenDto = { assetId: string; storageKey: string; token: string; expiresAt: Date; maxBytes: number; mime: CreativeMime };

/**
 * ADVERTISER_ADMIN of the owning organization asks to upload one image for one of its own uploadable bookings. Creates the UPLOADING asset
 * (opaque key, declared type and size validated against the allowlist) and returns a short-lived token for the direct upload. No bytes pass here.
 */
export async function requestUploadToken(db: Database, member: MemberClaim, bookingId: string, input: unknown, options: Options = {}, deps: CreativeDeps = {}): Promise<UploadTokenDto> {
  const parsed = uploadTokenRequestSchema.safeParse(input);
  await assertMember(db, member, "UPLOAD_CREATIVE");
  if (!isUuid(bookingId)) throw notFound();
  const runtime = runtimeOf(deps);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const declared = checkDeclaration(d.mime, d.sizeBytes);
  if (!declared.ok) throw invalid({ mime: declared.reason === "UNSUPPORTED_TYPE" ? REJECT_MESSAGES.UNSUPPORTED_TYPE : declared.reason === "TOO_LARGE" ? REJECT_MESSAGES.TOO_LARGE : "Enter the file size in bytes." });
  const now = deps.now ?? new Date();
  const config = deps.config ?? getCreativeConfig();
  return db.transaction(async (tx) => {
    await assertMember(tx, member, "UPLOAD_CREATIVE");
    const b = await repo.findOwnBooking(tx, bookingId, member.organizationId);
    if (!b) throw notFound();
    if (!isUploadableBookingStatus(b.status)) throw new AdminError("INVALID_TRANSITION", `Creatives cannot be uploaded for a ${b.status.toLowerCase()} booking.`);
    if (d.bookingLineId && !(await repo.lineBelongsToBooking(tx, d.bookingLineId, bookingId))) throw notFound("Booking line not found.");
    const asset = await repo.insertAsset(tx, {
      organizationId: member.organizationId,
      category: "CREATIVE",
      storageKey: generateStorageKey(),
      mime: declared.mime,
      sizeBytes: d.sizeBytes,
      createdBy: member.userId,
      bookingId,
      bookingLineId: d.bookingLineId ?? null,
      retentionUntil: retentionDeadline(now, config.retentionDays),
    });
    const target = await runtime.store.createUploadTarget({ assetId: asset.id, organizationId: member.organizationId, storageKey: asset.storageKey, mime: declared.mime, maxBytes: MAX_CREATIVE_IMAGE_BYTES, now, ttlSeconds: config.uploadTokenTtlSeconds });
    await recordAuditEvent(tx, { actorType: "USER", actorId: member.userId, entityType: "file_asset", entityId: asset.id, action: "CREATIVE_UPLOAD_REQUESTED", metadata: { mime: declared.mime, sizeBytes: d.sizeBytes, lineScoped: !!d.bookingLineId, rightsAcknowledged: true }, requestId: options.requestId });
    return { assetId: asset.id, storageKey: asset.storageKey, token: target.token, expiresAt: target.expiresAt, maxBytes: MAX_CREATIVE_IMAGE_BYTES, mime: declared.mime };
  });
}

// ---------------------------------------------------------------- portal: completion

type Completion = { kind: "version"; version: repo.VersionRow; asset: repo.AssetRow } | { kind: "rejected"; reason: keyof typeof REJECT_MESSAGES } | { kind: "missing" };

/**
 * Completion (single-use per asset): verifies the object exists, its size, magic bytes, real dimensions and sha256, runs the scan, then moves
 * UPLOADING to QUARANTINED and on to VERIFIED (clean scan) or REJECTED. An unscanned file stays QUARANTINED until an audited admin override.
 * A rejected upload is persisted (asset REJECTED, object deleted, audit row) and then reported as a validation error.
 */
export async function completeUpload(db: Database, member: MemberClaim, bookingId: string, input: unknown, options: Options = {}, deps: CreativeDeps = {}): Promise<CreativeVersionDto> {
  const parsed = completeUploadRequestSchema.safeParse(input);
  await assertMember(db, member, "UPLOAD_CREATIVE");
  if (!isUuid(bookingId)) throw notFound();
  const runtime = runtimeOf(deps);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  const outcome = await db.transaction(async (tx): Promise<Completion> => {
    await assertMember(tx, member, "UPLOAD_CREATIVE");
    const b = await repo.findOwnBooking(tx, bookingId, member.organizationId);
    if (!b) throw notFound();
    if (!isUploadableBookingStatus(b.status)) throw new AdminError("INVALID_TRANSITION", `Creatives cannot be uploaded for a ${b.status.toLowerCase()} booking.`);
    if (d.bookingLineId && !(await repo.lineBelongsToBooking(tx, d.bookingLineId, bookingId))) throw notFound("Booking line not found.");
    const asset = await repo.lockOwnAsset(tx, d.assetId, member.organizationId);
    if (!asset) throw notFound();
    // The asset is bound to the booking and line it was requested for (ADR 0010). Any other booking or line, or an unbound asset, is indistinguishable from unknown.
    if (asset.bookingId !== bookingId || asset.bookingLineId !== (d.bookingLineId ?? null)) throw notFound();
    if (asset.status !== "UPLOADING") {
      // Completion is single-use (ADR 0014): an asset that already has a version cannot be completed again, so a reused token or a repeated call
      // cannot swap the object under an existing version. A rejected or unknown asset is just gone for the caller.
      const existing = await repo.versionOfAsset(tx, asset.id);
      if (existing && existing.bookingId === bookingId) throw new AdminError("INVALID_TRANSITION", "This upload was already completed. Request a new upload to submit another file.");
      throw notFound();
    }
    const reject = async (reason: keyof typeof REJECT_MESSAGES, scan?: { status: "INFECTED" | "ERROR"; engine: string }): Promise<Completion> => {
      await runtime.store.delete(asset.storageKey);
      await repo.updateAsset(tx, asset.id, {
        status: "REJECTED",
        ...(scan ? { scanStatus: scan.status, scannedAt: now, scanEngine: scan.engine } : {}),
        retentionUntil: retentionDeadline(now, (deps.config ?? getCreativeConfig()).retentionDays),
      });
      await recordAuditEvent(tx, { actorType: "USER", actorId: member.userId, entityType: "file_asset", entityId: asset.id, action: "CREATIVE_UPLOAD_REJECTED", metadata: { reason }, requestId: options.requestId });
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
    const digest = sha256Hex(bytes);
    const scan = await runtime.scanner.scan(bytes);
    if (scan.status === "INFECTED") return reject("INFECTED", { status: "INFECTED", engine: scan.engine });
    if (scan.status === "ERROR") return reject("SCAN_ERROR", { status: "ERROR", engine: scan.engine });

    await repo.lockBookingCreatives(tx, bookingId);
    const clean = scan.status === "CLEAN";
    const verified = await repo.updateAsset(tx, asset.id, {
      sha256: digest,
      mime: inspection.mime,
      sizeBytes: bytes.length,
      // Passed inspection: QUARANTINED, and VERIFIED only on a clean scan. NOT_CONFIGURED leaves it quarantined (ADR 0010).
      status: clean ? "VERIFIED" : "QUARANTINED",
      verifiedAt: clean ? now : null,
      scanStatus: clean ? "CLEAN" : "NOT_SCANNED",
      scannedAt: clean ? now : null,
      scanEngine: scan.engine,
      retentionUntil: clean ? null : asset.retentionUntil,
    });
    const lineId = d.bookingLineId ?? null;
    const versionNo = await repo.nextVersionNo(tx, bookingId, lineId);
    const version = await repo.insertVersion(tx, {
      bookingId,
      bookingLineId: lineId,
      versionNo,
      fileAssetId: asset.id,
      sha256: digest,
      mime: inspection.mime,
      widthPx: inspection.widthPx,
      heightPx: inspection.heightPx,
      status: clean ? "IN_REVIEW" : "QUARANTINED",
      uploadedBy: member.userId,
      rightsAckAt: now,
      rightsAckTextVersion: RIGHTS_ACK_TEXT_VERSION,
    });
    // A newer upload replaces any older version still waiting for review. Approved versions stay until the new one is approved.
    const replaced = clean ? await repo.supersedeInScope(tx, bookingId, lineId, "IN_REVIEW", version.id) : [];
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: member.userId,
      entityType: "creative_version",
      entityId: version.id,
      action: "CREATIVE_UPLOAD_COMPLETED",
      metadata: { versionNo, status: version.status, scanStatus: verified.scanStatus, mime: inspection.mime, sizeBytes: bytes.length, supersededInReview: replaced.length },
      requestId: options.requestId,
    });
    return { kind: "version", version, asset: verified };
  });
  if (outcome.kind === "missing") throw invalid({ file: "No uploaded file was found. Upload the file with the token first." });
  if (outcome.kind === "rejected") throw invalid({ file: REJECT_MESSAGES[outcome.reason] });
  return toDto(outcome.version, outcome.asset);
}

// ---------------------------------------------------------------- staff: queue, override, review

export async function listCreatives(db: Database, ctx: Staff, input: unknown) {
  const parsed = listCreativesSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const rows = await repo.listVersions(db, parsed.data);
  return rows.map((r) => ({ ...r, scanOverridden: r.scanOverrideAt !== null }));
}

export async function getCreative(db: Database, ctx: Staff, id: string): Promise<StaffCreativeDto> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw notFound();
  const v = await repo.findVersion(db, id);
  const a = v ? await repo.findAsset(db, v.fileAssetId) : null;
  if (!v || !a) throw notFound();
  return toStaffDto(v, a);
}

/** Re-reads the stored bytes and compares sha256 with the immutable version row. Returns false on any mismatch or a missing object. */
async function bytesStillMatch(runtime: CreativeRuntime, asset: repo.AssetRow, expectedSha: string): Promise<boolean> {
  const bytes = await runtime.store.read(asset.storageKey, MAX_CREATIVE_IMAGE_BYTES);
  return bytes !== null && sha256Equal(sha256Hex(bytes), expectedSha);
}

/**
 * Releases a QUARANTINED asset whose scan could not run, with a mandatory reason, recorded on the asset and audited. The file already passed
 * inspection; the sha256 is re-verified here. Infected files are never released. The version moves to IN_REVIEW, it is not approved.
 */
export async function overrideScan(db: Database, ctx: Staff, versionId: string, input: unknown, options: Options = {}, deps: CreativeDeps = {}): Promise<StaffCreativeDto> {
  const parsed = scanOverrideRequestSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(versionId)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const runtime = runtimeOf(deps);
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const probe = await repo.findVersion(tx, versionId);
    if (!probe) throw notFound();
    await repo.lockBookingCreatives(tx, probe.bookingId);
    const v = await repo.lockVersion(tx, versionId);
    const a = v ? await repo.lockAsset(tx, v.fileAssetId) : null;
    if (!v || !a) throw notFound();
    if (v.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (v.status !== "QUARANTINED" || a.status !== "QUARANTINED") throw new AdminError("INVALID_TRANSITION", "Only a quarantined creative can be released.");
    if (a.scanStatus === "INFECTED") throw new AdminError("INVALID_TRANSITION", "A file that failed the scan cannot be released.");
    if (!(await bytesStillMatch(runtime, a, v.sha256))) throw new AdminError("INVALID_TRANSITION", "The stored file does not match its recorded hash. It cannot be released.");
    const asset = await repo.updateAsset(tx, a.id, { status: "VERIFIED", verifiedAt: now, scanOverrideBy: ctx.userId, scanOverrideAt: now, scanOverrideReason: parsed.data.reason, retentionUntil: null });
    const updated = await repo.updateVersion(tx, v.id, v.version, { status: "IN_REVIEW" });
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    const replaced = await repo.supersedeInScope(tx, v.bookingId, v.bookingLineId, "IN_REVIEW", v.id);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "creative_version", entityId: v.id, action: "CREATIVE_SCAN_OVERRIDDEN", metadata: { reasonGiven: true, scanStatus: a.scanStatus, supersededInReview: replaced.length, version: updated.version }, requestId: options.requestId });
    return toStaffDto(updated, asset);
  });
}

/**
 * Approve or reject a version. Only an IN_REVIEW version whose asset is VERIFIED can be decided; the stored bytes are re-hashed at approval;
 * approval needs the rights acknowledgement recorded at upload and a clearance reference, and supersedes the previous approved version of the same scope.
 */
export async function reviewCreative(db: Database, ctx: Staff, versionId: string, input: unknown, options: Options = {}, deps: CreativeDeps = {}): Promise<StaffCreativeDto> {
  const parsed = reviewRequestSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(versionId)) throw notFound();
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  const d = parsed.data;
  const runtime = d.decision === "APPROVE" ? runtimeOf(deps) : null;
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const probe = await repo.findVersion(tx, versionId);
    if (!probe) throw notFound();
    await repo.lockBookingCreatives(tx, probe.bookingId);
    const v = await repo.lockVersion(tx, versionId);
    const a = v ? await repo.lockAsset(tx, v.fileAssetId) : null;
    if (!v || !a) throw notFound();
    if (v.version !== d.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (v.status !== "IN_REVIEW") throw new AdminError("INVALID_TRANSITION", `A ${v.status.toLowerCase().replace("_", " ")} creative cannot be decided.`);
    if (a.status !== "VERIFIED") throw new AdminError("INVALID_TRANSITION", "Only a verified file can be reviewed.");
    if (d.decision === "REJECT") {
      const updated = await repo.updateVersion(tx, v.id, v.version, { status: "REJECTED", decisionBy: ctx.userId, decisionAt: now, rejectionReason: d.reason });
      if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "creative_version", entityId: v.id, action: "CREATIVE_REJECTED", metadata: { versionNo: v.versionNo, reasonGiven: true, version: updated.version }, requestId: options.requestId });
      return toStaffDto(updated, a);
    }
    if (!v.rightsAckAt) throw new AdminError("INVALID_TRANSITION", "The advertiser's rights acknowledgement is missing.");
    if (a.scanOverrideBy === ctx.userId && (deps.requireDifferentApprover ?? creativeApproveRequiresDifferentStaff())) {
      throw new AdminError("FORBIDDEN", "A different staff member must approve a creative whose scan you overrode.");
    }
    if (!runtime || !(await bytesStillMatch(runtime, a, v.sha256))) throw new AdminError("INVALID_TRANSITION", "The stored file does not match its recorded hash. It cannot be approved.");
    const replaced = await repo.supersedeInScope(tx, v.bookingId, v.bookingLineId, "APPROVED", v.id);
    const updated = await repo.updateVersion(tx, v.id, v.version, { status: "APPROVED", decisionBy: ctx.userId, decisionAt: now, regulatoryClearanceRef: d.regulatoryClearanceRef });
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await repo.repointLines(tx, v.bookingId, v.bookingLineId, v.id, replaced);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "creative_version", entityId: v.id, action: "CREATIVE_APPROVED", metadata: { versionNo: v.versionNo, supersededApproved: replaced.length, clearanceRecorded: true, version: updated.version }, requestId: options.requestId });
    return toStaffDto(updated, a);
  });
}

// ---------------------------------------------------------------- purge

export type PurgeResult = { purged: number; more: boolean };

async function purgeBatch(db: Database, actor: { type: "USER"; id: string } | { type: "SYSTEM" }, limit: number, options: Options, deps: CreativeDeps): Promise<PurgeResult> {
  const runtime = runtimeOf(deps);
  const now = deps.now ?? new Date();
  const bounded = Math.max(1, Math.min(limit, 100));
  const ids = await repo.purgeCandidates(db, now, bounded + 1);
  let purged = 0;
  for (const id of ids.slice(0, bounded)) {
    const done = await db.transaction(async (tx) => {
      const row = await repo.lockPurgeCandidate(tx, id, now);
      if (!row || !isRetentionElapsed(row.retentionUntil, now)) return false;
      await runtime.store.delete(row.storageKey);
      await repo.deleteAsset(tx, row.id);
      await recordAuditEvent(tx, { actorType: actor.type, ...(actor.type === "USER" ? { actorId: actor.id } : {}), entityType: "file_asset", entityId: row.id, action: "CREATIVE_ASSET_PURGED", metadata: { status: row.status }, requestId: options.requestId });
      return true;
    });
    if (done) purged++;
  }
  return { purged, more: ids.length > bounded };
}

/** Admin action: hard-deletes failed or abandoned creative uploads past retention (bounded, idempotent, audited). Assets with a version row are never touched. */
export async function purgeExpiredAssets(db: Database, ctx: Staff, input: unknown, options: Options = {}, deps: CreativeDeps = {}): Promise<PurgeResult> {
  const parsed = purgeRequestSchema.safeParse(input ?? {});
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(quoteZodFields(parsed.error));
  return purgeBatch(db, { type: "USER", id: ctx.userId }, parsed.data.limit, options, deps);
}

/** Cron variant: no staff session. Storage that is off or unavailable purges nothing. */
export async function purgeExpiredAssetsSystem(db: Database, limit: number, deps: CreativeDeps = {}): Promise<PurgeResult> {
  const runtime = deps.runtime === undefined ? getCreativeRuntime() : deps.runtime;
  if (!runtime) return { purged: 0, more: false };
  return purgeBatch(db, { type: "SYSTEM" }, limit, {}, { ...deps, runtime });
}

// ---------------------------------------------------------------- downloads

export type ServedAsset = { bytes: Uint8Array; mime: CreativeMime; assetId: string };

async function serve(tx: DbExecutor, runtime: CreativeRuntime, asset: repo.AssetRow, audit: { actorId: string; requestId?: string; via: "portal" | "staff" }): Promise<ServedAsset> {
  // Only a VERIFIED, private creative of an allowed type with a recorded hash is ever served.
  const mime = (ALLOWED_CREATIVE_MIMES as readonly string[]).includes(asset.mime) ? (asset.mime as CreativeMime) : null;
  if (asset.status !== "VERIFIED" || asset.access !== "PRIVATE" || !asset.sha256 || !mime) throw notFound();
  const bytes = await runtime.store.read(asset.storageKey, MAX_CREATIVE_IMAGE_BYTES);
  if (!bytes || !sha256Equal(sha256Hex(bytes), asset.sha256)) throw notFound();
  await recordAuditEvent(tx, { actorType: "USER", actorId: audit.actorId, entityType: "file_asset", entityId: asset.id, action: "CREATIVE_DOWNLOADED", metadata: { via: audit.via }, requestId: audit.requestId });
  return { bytes, mime, assetId: asset.id };
}

/** Owning-organization members only (any role). Quarantined, rejected and uploading assets, and other organizations' assets, are all 404 with no bytes. */
export async function readOwnAsset(db: Database, member: MemberClaim, assetId: string, options: Options = {}, deps: CreativeDeps = {}): Promise<ServedAsset> {
  await assertMember(db, member, "VIEW_BOOKINGS");
  if (!isUuid(assetId)) throw notFound();
  const runtime = runtimeOf(deps);
  return db.transaction(async (tx) => {
    await assertMember(tx, member, "VIEW_BOOKINGS");
    const asset = await repo.findOwnAsset(tx, assetId, member.organizationId);
    if (!asset) throw notFound();
    return serve(tx, runtime, asset, { actorId: member.userId, requestId: options.requestId, via: "portal" });
  });
}

/** Staff download by creative version id, same VERIFIED-only rule. */
export async function readAssetForStaff(db: Database, ctx: Staff, versionId: string, options: Options = {}, deps: CreativeDeps = {}): Promise<ServedAsset> {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(versionId)) throw notFound();
  const runtime = runtimeOf(deps);
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const v = await repo.findVersion(tx, versionId);
    const asset = v ? await repo.findAsset(tx, v.fileAssetId) : null;
    if (!asset) throw notFound();
    return serve(tx, runtime, asset, { actorId: ctx.userId, requestId: options.requestId, via: "staff" });
  });
}
