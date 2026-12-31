import { issueToken, verifyToken } from "./pure";
import type { CreativeMime, PrivateMediaStore, StoredObjectHead, TokenVerification, UploadTarget } from "./types";

/**
 * In-memory private media store for development and tests only. Selection is gated by selectCreativeStorageAdapter
 * (src/lib/adapters.ts), which refuses it unless APP_ENV is development or test.
 *
 * The real Vercel Blob adapter is NOT implemented: @vercel/blob is not a dependency and its private-store and client-upload
 * API was not verified from installed typings (ADR 0010). Nothing here guesses that API.
 */

type Entry = { bytes: Uint8Array; mime: CreativeMime; assetId: string; organizationId: string };

export class MemoryMediaStore implements PrivateMediaStore {
  readonly kind = "test" as const;
  private readonly objects = new Map<string, Entry>();

  constructor(private readonly secret: string) {}

  async createUploadTarget(input: { assetId: string; organizationId: string; storageKey: string; mime: CreativeMime; maxBytes: number; now: Date; ttlSeconds: number }): Promise<UploadTarget> {
    const { token, expiresAt } = issueToken({ purpose: "upload", assetId: input.assetId, organizationId: input.organizationId, storageKey: input.storageKey, mime: input.mime, maxBytes: input.maxBytes, now: input.now, ttlSeconds: input.ttlSeconds }, this.secret);
    return { storageKey: input.storageKey, token, expiresAt };
  }

  /**
   * Stands in for the browser's direct upload to the store. The token must be unexpired, issued for upload, and scoped to exactly
   * this asset, organization and key; the body must not exceed the token's size ceiling, and the key must not hold an object yet. Returns the verification outcome.
   */
  clientUpload(input: { token: string; assetId: string; organizationId: string; storageKey: string; bytes: Uint8Array; now: Date }): TokenVerification | { ok: false; reason: "TOO_LARGE" | "ALREADY_UPLOADED" } {
    const verified = verifyToken(input.token, this.secret, input.now, { purpose: "upload", assetId: input.assetId, organizationId: input.organizationId, storageKey: input.storageKey });
    if (!verified.ok) return verified;
    if (input.bytes.length > verified.claims.maxBytes) return { ok: false, reason: "TOO_LARGE" };
    // No-overwrite semantics (ADR 0014): a token writes its key once. A second write, even inside the token lifetime, cannot replace an object.
    if (this.objects.has(input.storageKey)) return { ok: false, reason: "ALREADY_UPLOADED" };
    this.objects.set(input.storageKey, { bytes: Uint8Array.from(input.bytes), mime: verified.claims.mime, assetId: input.assetId, organizationId: input.organizationId });
    return verified;
  }

  async head(storageKey: string): Promise<StoredObjectHead | null> {
    const entry = this.objects.get(storageKey);
    return entry ? { sizeBytes: entry.bytes.length } : null;
  }

  async read(storageKey: string, maxBytes: number): Promise<Uint8Array | null> {
    const entry = this.objects.get(storageKey);
    if (!entry || entry.bytes.length > maxBytes) return null;
    return Uint8Array.from(entry.bytes);
  }

  async delete(storageKey: string): Promise<void> {
    this.objects.delete(storageKey);
  }

  /** Test helper: number of stored objects. */
  get size(): number {
    return this.objects.size;
  }
}
