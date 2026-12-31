import type { SCAN_STATUSES } from "@/db/schema/delivery";

/**
 * Creative storage contracts (Release B6, ADR 0010). Ports live here; adapters live in storage.ts and scanner.ts.
 * No port ever receives or returns a client filename: the opaque storage key is the only name for the bytes.
 */

export type ScanStatus = (typeof SCAN_STATUSES)[number];

/** Safe inspected types only. MP4, SVG, HTML and everything else are refused. */
export const ALLOWED_CREATIVE_MIMES = ["image/jpeg", "image/png"] as const;
export type CreativeMime = (typeof ALLOWED_CREATIVE_MIMES)[number];

export const MAX_CREATIVE_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION_PX = 10_000;
export const MAX_IMAGE_PIXELS = 50_000_000;
export const MAX_UPLOAD_TOKEN_TTL_SECONDS = 900;

/** Version of the rights acknowledgement text recorded on creative_version.rights_ack_text_version. */
export const RIGHTS_ACK_TEXT_VERSION = "2026-01";

export type ParsedImage = { mime: CreativeMime; widthPx: number; heightPx: number };

export type ImageRejectReason =
  | "EMPTY"
  | "TOO_LARGE"
  | "UNSUPPORTED_TYPE"
  | "MIME_MISMATCH"
  | "MALFORMED"
  | "TRUNCATED"
  | "TRAILING_DATA"
  | "DIMENSIONS_INVALID"
  | "DIMENSIONS_TOO_LARGE"
  | "ACTIVE_CONTENT";

export type ImageInspection = ({ ok: true } & ParsedImage) | { ok: false; reason: ImageRejectReason };

export type TokenPurpose = "upload" | "download";

/** Claims inside a scoped token. The token is bound to one asset, one organization, one key and one declared type. */
export type TokenClaims = {
  purpose: TokenPurpose;
  assetId: string;
  organizationId: string;
  storageKey: string;
  mime: CreativeMime;
  maxBytes: number;
  expiresAtEpochSeconds: number;
};

export type TokenVerification =
  | { ok: true; claims: TokenClaims }
  | { ok: false; reason: "MALFORMED" | "BAD_SIGNATURE" | "EXPIRED" | "WRONG_PURPOSE" | "SCOPE_MISMATCH" };

export type UploadTarget = { storageKey: string; token: string; expiresAt: Date };

export type StoredObjectHead = { sizeBytes: number };

/**
 * Private media store. Direct client upload only: the application never streams upload bytes through a Function.
 * Objects are never public. Reads for inspection are bounded by maxBytes.
 */
export interface PrivateMediaStore {
  readonly kind: "test" | "vercel-blob";
  /** Issues a short-lived scoped token for one direct upload of one key. */
  createUploadTarget(input: { assetId: string; organizationId: string; storageKey: string; mime: CreativeMime; maxBytes: number; now: Date; ttlSeconds: number }): Promise<UploadTarget>;
  /** Returns the stored size, or null when no object exists at the key. */
  head(storageKey: string): Promise<StoredObjectHead | null>;
  /** Reads at most maxBytes (null if absent or larger). Used for inspection and for the served stream. */
  read(storageKey: string, maxBytes: number): Promise<Uint8Array | null>;
  /** Idempotent: deleting a missing object succeeds. */
  delete(storageKey: string): Promise<void>;
}

export type ScanResult = { status: ScanStatus | "NOT_CONFIGURED"; engine: string };

/** Malware scanner. NOT_CONFIGURED never releases an asset from quarantine (ADR 0010). */
export interface MalwareScanner {
  readonly kind: "test" | "not-configured";
  scan(bytes: Uint8Array): Promise<ScanResult>;
}
