import "server-only";
import { access } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Database, DbExecutor } from "@/db/client";
import { placement, publicSettings, readinessRecord, site } from "@/db/schema";
import { AdminError } from "@/modules/admin/errors";
import { assertActiveAdmin } from "@/modules/admin/authz";
import { recordAuditEvent } from "@/modules/audit/repo";
import type { StaffContext } from "@/modules/identity/access";
import { isUuid } from "@/modules/leads/query";
import { parseAccraDate } from "./dates";
import { evaluatePublishReadiness, missingSpecs, type Evaluation, type ReadinessSnapshot } from "./readiness";
import {
  isValidPhotoRef,
  lifecycleSchema,
  placementCreateSchema,
  placementUpdateSchema,
  readinessUpsertSchema,
  settingsUpdateSchema,
  siteCreateSchema,
  siteUpdateSchema,
  unpublishSchema,
  zodFields,
} from "./schema";

type Ctx = Pick<StaffContext, "userId">;
export type CatalogDeps = { now?: Date; photoExists?: (ref: string) => Promise<boolean> };

const STALE = "This record changed since you loaded it. Reload and try again.";
const invalid = (fields: Record<string, string>) => new AdminError("VALIDATION_ERROR", "Review the fields", fields);

/** Default existence check: the reference was already pattern-validated, and is resolved under public/. */
export async function publicFileExists(ref: string): Promise<boolean> {
  if (!isValidPhotoRef(ref)) return false;
  const root = path.resolve(process.cwd(), "public");
  const full = path.resolve(root, ref);
  if (!full.startsWith(root + path.sep)) return false;
  try {
    await access(full);
    return true;
  } catch {
    return false;
  }
}

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Maps a unique slug violation to a field error and rethrows anything else. */
async function withSlugCheck<T>(field: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isUniqueViolation(error)) throw invalid({ [field]: "This slug is already in use" });
    throw error;
  }
}

const changedKeys = (data: Record<string, unknown>): string => Object.keys(data).filter((k) => k !== "expectedVersion").sort().join(",");

// ---------------------------------------------------------------- sites

export async function listSites(db: Database, ctx: Ctx) {
  await assertActiveAdmin(db, ctx);
  const sites = await db.select().from(site).orderBy(asc(site.internalName), asc(site.id));
  const placements = await db.select().from(placement).orderBy(asc(placement.publicSlug));
  return sites.map((s) => ({ ...s, placements: placements.filter((p) => p.siteId === s.id) }));
}

export async function getSite(db: Database, ctx: Ctx, id: string) {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Site not found.");
  const [row] = await db.select().from(site).where(eq(site.id, id)).limit(1);
  if (!row) throw new AdminError("NOT_FOUND", "Site not found.");
  const placements = await db.select().from(placement).where(eq(placement.siteId, id)).orderBy(asc(placement.publicSlug));
  const readiness = await db.select().from(readinessRecord).where(eq(readinessRecord.siteId, id)).orderBy(asc(readinessRecord.requirementType), asc(readinessRecord.createdAt));
  return { site: row, placements, readiness };
}

export async function getPlacement(db: Database, ctx: Ctx, id: string, deps: CatalogDeps = {}) {
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Placement not found.");
  const [row] = await db.select().from(placement).where(eq(placement.id, id)).limit(1);
  if (!row) throw new AdminError("NOT_FOUND", "Placement not found.");
  const [parent] = await db.select().from(site).where(eq(site.id, row.siteId)).limit(1);
  const evaluation = await evaluate(db, row, parent!, deps);
  return { placement: row, site: parent!, missing: evaluation.missing };
}

export async function createSite(db: Database, ctx: Ctx, input: unknown, requestId?: string) {
  const parsed = siteCreateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  return withSlugCheck("slug", () =>
    db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const [row] = await tx.insert(site).values(parsed.data).returning();
      if (!row) throw new Error("site insert returned no row");
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "site", entityId: row.id, action: "SITE_CREATED", metadata: { version: row.version }, requestId });
      return row;
    }),
  );
}

export async function updateSite(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string) {
  const parsed = siteUpdateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Site not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const { expectedVersion, ...changes } = parsed.data;
  return withSlugCheck("slug", () =>
    db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const [current] = await tx.select().from(site).where(eq(site.id, id)).for("update").limit(1);
      if (!current) throw new AdminError("NOT_FOUND", "Site not found.");
      if (current.version !== expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
      if (changes.slug !== undefined && changes.slug !== current.slug && current.publishedAt) {
        throw invalid({ slug: "The slug cannot change after the site was published" });
      }
      // Latitude and longitude only change together, and a published site must keep a public title, area and city.
      const [updated] = await tx
        .update(site)
        .set({ ...changes, version: sql`${site.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(site.id, id), eq(site.version, expectedVersion)))
        .returning();
      if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "site", entityId: id, action: "SITE_UPDATED", metadata: { fields: changedKeys(parsed.data), version: updated.version }, requestId });
      return updated;
    }),
  );
}

// ----------------------------------------------------------- placements

export async function createPlacement(db: Database, ctx: Ctx, siteId: string, input: unknown, requestId?: string) {
  const parsed = placementCreateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(siteId)) throw new AdminError("NOT_FOUND", "Site not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const d = parsed.data;
  return withSlugCheck("publicSlug", () =>
    db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const [parent] = await tx.select({ id: site.id }).from(site).where(eq(site.id, siteId)).for("share").limit(1);
      if (!parent) throw new AdminError("NOT_FOUND", "Site not found.");
      const [row] = await tx
        .insert(placement)
        .values({
          siteId,
          format: d.format,
          publicSlug: d.publicSlug,
          publicTitle: d.publicTitle,
          publicSummary: d.publicSummary ?? null,
          photoAssetRef: d.photoAssetRef ?? null,
          widthMm: d.widthMm ?? null,
          heightMm: d.heightMm ?? null,
          resolutionWidthPx: d.resolutionWidthPx ?? null,
          resolutionHeightPx: d.resolutionHeightPx ?? null,
          orientation: d.orientation ?? null,
          operatingHoursSpec: d.operatingHoursSpec ?? null,
          capacity: d.format === "WALL" ? 1 : (d.capacity as number),
          creativeSpecPublic: d.creativeSpecPublic ?? null,
          pricePesewas: d.pricePesewas ?? null,
          pricePublishApproved: d.pricePublishApproved ?? false,
        })
        .returning();
      if (!row) throw new Error("placement insert returned no row");
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "placement", entityId: row.id, action: "PLACEMENT_CREATED", metadata: { siteId, format: row.format, version: row.version }, requestId });
      return row;
    }),
  );
}

export async function updatePlacement(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: CatalogDeps = {}) {
  const parsed = placementUpdateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Placement not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const { expectedVersion, ...changes } = parsed.data;
  return withSlugCheck("publicSlug", () =>
    db.transaction(async (tx) => {
      await assertActiveAdmin(tx, ctx);
      const [current] = await tx.select().from(placement).where(eq(placement.id, id)).for("update").limit(1);
      if (!current) throw new AdminError("NOT_FOUND", "Placement not found.");
      if (current.version !== expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
      if (changes.publicSlug !== undefined && changes.publicSlug !== current.publicSlug && current.publishedAt) {
        throw invalid({ publicSlug: "The slug cannot change after the placement was published" });
      }
      const merged = { ...current, ...changes };
      const formatErrors = placementCreateSchema.safeParse({
        format: merged.format,
        publicSlug: merged.publicSlug,
        publicTitle: merged.publicTitle,
        widthMm: merged.widthMm,
        heightMm: merged.heightMm,
        resolutionWidthPx: merged.resolutionWidthPx,
        resolutionHeightPx: merged.resolutionHeightPx,
        orientation: merged.orientation,
        operatingHoursSpec: merged.operatingHoursSpec,
        capacity: merged.capacity,
        pricePesewas: merged.pricePesewas,
        pricePublishApproved: merged.pricePublishApproved,
      });
      if (!formatErrors.success) throw invalid(zodFields(formatErrors.error));
      if (current.state === "READY") {
        // Live listings cannot be edited into an incomplete state. Unpublish first to remove content.
        const missing = missingSpecs(merged);
        const photoOk = merged.photoAssetRef ? await (deps.photoExists ?? publicFileExists)(merged.photoAssetRef) : false;
        if (!merged.photoAssetRef || !photoOk) missing.push({ code: "photo", message: "A live placement needs a valid photo" });
        if (missing.length) throw new AdminError("PUBLISH_BLOCKED", "This placement is live and the change would leave it incomplete.", Object.fromEntries(missing.map((m) => [m.code, m.message])));
      }
      // The approval covers one amount. Changing the amount withdraws it unless this same request re-approves.
      const priceChanged = changes.pricePesewas !== undefined && changes.pricePesewas !== current.pricePesewas;
      if (priceChanged && changes.pricePublishApproved !== true) changes.pricePublishApproved = false;
      const [updated] = await tx
        .update(placement)
        .set({ ...changes, version: sql`${placement.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(placement.id, id), eq(placement.version, expectedVersion)))
        .returning();
      if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "placement", entityId: id, action: "PLACEMENT_UPDATED", metadata: { fields: changedKeys(parsed.data), version: updated.version }, requestId });
      return updated;
    }),
  );
}

// ------------------------------------------------------------ readiness

const CURRENT = ["PENDING", "VERIFIED", "NOT_REQUIRED"] as const;

export async function loadRecords(executor: DbExecutor, siteId: string, placementId: string): Promise<ReadinessSnapshot[]> {
  const rows = await executor
    .select({
      placementId: readinessRecord.placementId,
      requirementType: readinessRecord.requirementType,
      status: readinessRecord.status,
      validUntil: readinessRecord.validUntil,
      noExpiry: readinessRecord.noExpiry,
      notRequiredReason: readinessRecord.notRequiredReason,
    })
    .from(readinessRecord)
    .where(and(eq(readinessRecord.siteId, siteId), inArray(readinessRecord.status, [...CURRENT]), or(isNull(readinessRecord.placementId), eq(readinessRecord.placementId, placementId))));
  return rows;
}

async function evaluate(executor: DbExecutor, p: typeof placement.$inferSelect, s: typeof site.$inferSelect, deps: CatalogDeps): Promise<Evaluation> {
  const now = deps.now ?? new Date();
  const records = await loadRecords(executor, s.id, p.id);
  const photoExists = p.photoAssetRef ? await (deps.photoExists ?? publicFileExists)(p.photoAssetRef) : false;
  return evaluatePublishReadiness({ site: s, placement: p, placementId: p.id, records, photoExists, now });
}

export async function upsertReadiness(db: Database, ctx: Ctx, siteId: string, input: unknown, requestId?: string, deps: CatalogDeps = {}) {
  const parsed = readinessUpsertSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(siteId)) throw new AdminError("NOT_FOUND", "Site not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const d = parsed.data;
  const now = deps.now ?? new Date();
  const validUntil = d.validUntil ? parseAccraDate(d.validUntil) : null;
  if (d.status === "VERIFIED" && validUntil && validUntil.getTime() <= now.getTime()) throw invalid({ validUntil: "The expiry date must be in the future" });
  const placementId = d.placementId ?? null;

  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const [parent] = await tx.select({ id: site.id }).from(site).where(eq(site.id, siteId)).for("update").limit(1);
    if (!parent) throw new AdminError("NOT_FOUND", "Site not found.");
    if (placementId) {
      const [own] = await tx.select({ id: placement.id }).from(placement).where(and(eq(placement.id, placementId), eq(placement.siteId, siteId))).limit(1);
      if (!own) throw invalid({ placementId: "This placement does not belong to the site" });
    }
    const [existing] = await tx
      .select()
      .from(readinessRecord)
      .where(
        and(
          eq(readinessRecord.siteId, siteId),
          placementId ? eq(readinessRecord.placementId, placementId) : isNull(readinessRecord.placementId),
          eq(readinessRecord.requirementType, d.requirementType),
          inArray(readinessRecord.status, [...CURRENT]),
        ),
      )
      .for("update")
      .limit(1);
    if (existing && d.expectedVersion !== existing.version) throw new AdminError("VERSION_CONFLICT", STALE);
    if (!existing && d.expectedVersion !== undefined) throw new AdminError("VERSION_CONFLICT", STALE);

    const verified = d.status === "VERIFIED";
    const values = {
      status: d.status,
      validUntil: verified ? validUntil : null,
      noExpiry: verified ? d.noExpiry === true : false,
      notRequiredReason: d.status === "NOT_REQUIRED" ? d.notRequiredReason! : null,
      privateReference: d.privateReference ?? null,
      privateNotes: d.privateNotes ?? null,
      verifiedBy: verified ? ctx.userId : null,
      verifiedAt: verified ? now : null,
    };
    let version: number;
    let recordId: string;
    if (existing) {
      const [updated] = await tx
        .update(readinessRecord)
        .set({ ...values, version: sql`${readinessRecord.version} + 1`, updatedAt: sql`now()` })
        .where(and(eq(readinessRecord.id, existing.id), eq(readinessRecord.version, existing.version)))
        .returning({ id: readinessRecord.id, version: readinessRecord.version });
      if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
      ({ id: recordId, version } = updated);
    } else {
      const [created] = await tx
        .insert(readinessRecord)
        .values({ siteId, placementId, requirementType: d.requirementType, ...values })
        .returning({ id: readinessRecord.id, version: readinessRecord.version });
      if (!created) throw new Error("readiness insert returned no row");
      ({ id: recordId, version } = created);
    }
    await recordAuditEvent(tx, {
      actorType: "USER",
      actorId: ctx.userId,
      entityType: "readiness_record",
      entityId: recordId,
      action: "READINESS_RECORDED",
      metadata: { siteId, ...(placementId ? { placementId } : {}), requirementType: d.requirementType, status: d.status, noExpiry: values.noExpiry, version },
      requestId,
    });
    const paused = await reconcileLive(tx, ctx, siteId, placementId, deps, requestId);
    return { id: recordId, version, status: d.status, pausedPlacementIds: paused };
  });
}

/**
 * After a readiness change, any live placement that no longer satisfies the gate is paused in the same
 * transaction, and its cached expiry summary is refreshed. Expiry by time needs no write: it is
 * excluded at query time.
 */
async function reconcileLive(tx: DbExecutor, ctx: Ctx, siteId: string, placementId: string | null, deps: CatalogDeps, requestId?: string): Promise<string[]> {
  const [s] = await tx.select().from(site).where(eq(site.id, siteId)).limit(1);
  if (!s) return [];
  const live = await tx
    .select()
    .from(placement)
    .where(and(eq(placement.siteId, siteId), eq(placement.state, "READY"), placementId ? eq(placement.id, placementId) : sql`true`))
    .for("update");
  const paused: string[] = [];
  for (const p of live) {
    const result = await evaluate(tx, p, s, deps);
    if (result.missing.length > 0) {
      await tx.update(placement).set({ state: "PAUSED", version: sql`${placement.version} + 1`, updatedAt: sql`now()` }).where(eq(placement.id, p.id));
      await recordAuditEvent(tx, { actorType: "SYSTEM", entityType: "placement", entityId: p.id, action: "PLACEMENT_AUTO_PAUSED", metadata: { cause: "readiness_changed", missing: result.missing.map((m) => m.code).join(","), by: ctx.userId }, requestId });
      paused.push(p.id);
    } else {
      await tx.update(placement).set({ readinessValidUntil: result.validUntil, updatedAt: sql`now()` }).where(eq(placement.id, p.id));
    }
  }
  return paused;
}

// ------------------------------------------------------------ lifecycle

type LifecycleResult = { placement: typeof placement.$inferSelect; siteId: string };

/** Locks site then placement in a fixed order so publish, unpublish and readiness edits cannot deadlock. */
async function lockPair(tx: DbExecutor, id: string) {
  const [probe] = await tx.select({ siteId: placement.siteId }).from(placement).where(eq(placement.id, id)).limit(1);
  if (!probe) throw new AdminError("NOT_FOUND", "Placement not found.");
  const [s] = await tx.select().from(site).where(eq(site.id, probe.siteId)).for("update").limit(1);
  const [p] = await tx.select().from(placement).where(eq(placement.id, id)).for("update").limit(1);
  if (!s || !p || p.siteId !== s.id) throw new AdminError("NOT_FOUND", "Placement not found.");
  return { s, p };
}

export async function publishPlacement(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string, deps: CatalogDeps = {}): Promise<LifecycleResult> {
  const parsed = lifecycleSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Placement not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const now = deps.now ?? new Date();
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const { s, p } = await lockPair(tx, id);
    if (p.version !== parsed.data.expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    if (p.state === "READY") throw new AdminError("INVALID_TRANSITION", "This placement is already published.");
    if (p.state === "ARCHIVED") throw new AdminError("INVALID_TRANSITION", "An archived placement cannot be published.");
    const result = await evaluate(tx, p, s, { ...deps, now });
    if (result.missing.length > 0) {
      throw new AdminError("PUBLISH_BLOCKED", "This placement is not ready to publish.", Object.fromEntries(result.missing.map((m) => [m.code, m.message])));
    }
    if (s.state !== "READY") {
      await tx.update(site).set({ state: "READY", publishedAt: s.publishedAt ?? now, version: sql`${site.version} + 1`, updatedAt: sql`now()` }).where(eq(site.id, s.id));
      await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "site", entityId: s.id, action: "SITE_PUBLISHED", metadata: { cause: "placement_publish" }, requestId });
    }
    const [updated] = await tx
      .update(placement)
      .set({ state: "READY", publishedAt: p.publishedAt ?? now, readinessVerifiedAt: now, readinessValidUntil: result.validUntil, version: sql`${placement.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(placement.id, id), eq(placement.version, parsed.data.expectedVersion)))
      .returning();
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "placement", entityId: id, action: "PLACEMENT_PUBLISHED", metadata: { reasonLength: parsed.data.reason.length, fromState: p.state, version: updated.version, hasExpiry: result.validUntil !== null }, requestId });
    return { placement: updated, siteId: s.id };
  });
}

const AUDIT_ACTION = { unpublish: "PLACEMENT_UNPUBLISHED", pause: "PLACEMENT_PAUSED", archive: "PLACEMENT_ARCHIVED" } as const;
const TARGET = { unpublish: "DRAFT", pause: "PAUSED", archive: "ARCHIVED" } as const;

export async function unpublishPlacement(db: Database, ctx: Ctx, id: string, input: unknown, requestId?: string): Promise<LifecycleResult> {
  const parsed = unpublishSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!isUuid(id)) throw new AdminError("NOT_FOUND", "Placement not found.");
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const { action, reason, expectedVersion } = parsed.data;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    const { s, p } = await lockPair(tx, id);
    if (p.version !== expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    const to = TARGET[action];
    const allowed = action === "archive" ? p.state !== "ARCHIVED" : p.state === "READY" || (action === "unpublish" && p.state === "PAUSED");
    if (!allowed) throw new AdminError("INVALID_TRANSITION", `A ${p.state.toLowerCase()} placement cannot be ${action === "unpublish" ? "unpublished" : action === "pause" ? "paused" : "archived"}.`);
    const [updated] = await tx
      .update(placement)
      .set({ state: to, ...(to === "DRAFT" ? { publishedAt: null, readinessVerifiedAt: null, readinessValidUntil: null } : {}), version: sql`${placement.version} + 1`, updatedAt: sql`now()` })
      .where(and(eq(placement.id, id), eq(placement.version, expectedVersion)))
      .returning();
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "placement", entityId: id, action: AUDIT_ACTION[action], metadata: { reasonLength: reason.length, fromState: p.state, toState: to, version: updated.version }, requestId });
    return { placement: updated, siteId: s.id };
  });
}

// ------------------------------------------------------------- settings

export async function getSettings(db: Database, ctx: Ctx) {
  await assertActiveAdmin(db, ctx);
  await db.insert(publicSettings).values({ id: 1 }).onConflictDoNothing({ target: publicSettings.id });
  const [row] = await db.select().from(publicSettings).where(eq(publicSettings.id, 1)).limit(1);
  return row!;
}

export async function updateSettings(db: Database, ctx: Ctx, input: unknown, requestId?: string) {
  const parsed = settingsUpdateSchema.safeParse(input);
  await assertActiveAdmin(db, ctx);
  if (!parsed.success) throw invalid(zodFields(parsed.error));
  const { expectedVersion, ...changes } = parsed.data;
  return db.transaction(async (tx) => {
    await assertActiveAdmin(tx, ctx);
    await tx.insert(publicSettings).values({ id: 1 }).onConflictDoNothing({ target: publicSettings.id });
    const [current] = await tx.select().from(publicSettings).where(eq(publicSettings.id, 1)).for("update").limit(1);
    if (!current || current.version !== expectedVersion) throw new AdminError("VERSION_CONFLICT", STALE);
    const [updated] = await tx
      .update(publicSettings)
      .set({ ...changes, updatedBy: ctx.userId, updatedAt: sql`now()`, version: sql`${publicSettings.version} + 1` })
      .where(and(eq(publicSettings.id, 1), eq(publicSettings.version, expectedVersion)))
      .returning();
    if (!updated) throw new AdminError("VERSION_CONFLICT", STALE);
    await recordAuditEvent(tx, { actorType: "USER", actorId: ctx.userId, entityType: "public_settings", entityId: "1", action: "SETTINGS_UPDATED", metadata: { fields: changedKeys(parsed.data), version: updated.version }, requestId });
    return updated;
  });
}
