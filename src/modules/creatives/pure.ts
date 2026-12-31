import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  ALLOWED_CREATIVE_MIMES,
  MAX_CREATIVE_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION_PX,
  MAX_IMAGE_PIXELS,
  MAX_UPLOAD_TOKEN_TTL_SECONDS,
  type CreativeMime,
  type ImageInspection,
  type ImageRejectReason,
  type TokenClaims,
  type TokenPurpose,
  type TokenVerification,
} from "./types";

/** Pure creative helpers: no I/O, no database. Unit tested with crafted fixtures. */

// ---------- MIME allowlist ----------

/** Normalizes a client-declared content type. Parameters and case are dropped; anything outside the allowlist returns null. */
export function normalizeDeclaredMime(declared: string): CreativeMime | null {
  const base = declared.split(";")[0]!.trim().toLowerCase();
  return (ALLOWED_CREATIVE_MIMES as readonly string[]).includes(base) ? (base as CreativeMime) : null;
}

export type DeclarationCheck = { ok: true; mime: CreativeMime } | { ok: false; reason: "UNSUPPORTED_TYPE" | "EMPTY" | "TOO_LARGE" | "SIZE_INVALID" };

/** Validates the declared type and size before any asset row or token exists. MP4 is always refused (no reliable inspection path). */
export function checkDeclaration(declaredMime: string, declaredSizeBytes: number): DeclarationCheck {
  const mime = normalizeDeclaredMime(declaredMime);
  if (!mime) return { ok: false, reason: "UNSUPPORTED_TYPE" };
  if (!Number.isSafeInteger(declaredSizeBytes)) return { ok: false, reason: "SIZE_INVALID" };
  if (declaredSizeBytes <= 0) return { ok: false, reason: "EMPTY" };
  if (declaredSizeBytes > MAX_CREATIVE_IMAGE_BYTES) return { ok: false, reason: "TOO_LARGE" };
  return { ok: true, mime };
}

// ---------- hashing and keys ----------

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256Equal(a: string, b: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

const KEY_PATTERN = /^cr\/[A-Za-z0-9_-]{43}$/;

/** Opaque storage key: 256 random bits, no organization, booking, filename or time inside it. */
export function generateStorageKey(): string {
  return `cr/${randomBytes(32).toString("base64url")}`;
}

export function isValidStorageKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

// ---------- scoped tokens ----------

const b64 = (value: Buffer | string) => Buffer.from(value).toString("base64url");

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/** Issues an HMAC-signed token bound to one asset, organization, key, type and size ceiling. TTL is capped at 15 minutes. */
export function issueToken(claims: Omit<TokenClaims, "expiresAtEpochSeconds"> & { now: Date; ttlSeconds: number }, secret: string): { token: string; expiresAt: Date } {
  if (secret.length < 32) throw new Error("token secret is too short");
  const ttl = Math.min(Math.max(1, Math.floor(claims.ttlSeconds)), MAX_UPLOAD_TOKEN_TTL_SECONDS);
  const expiresAtEpochSeconds = Math.floor(claims.now.getTime() / 1000) + ttl;
  const body: TokenClaims = {
    purpose: claims.purpose,
    assetId: claims.assetId,
    organizationId: claims.organizationId,
    storageKey: claims.storageKey,
    mime: claims.mime,
    maxBytes: claims.maxBytes,
    expiresAtEpochSeconds,
  };
  const payload = b64(JSON.stringify(body));
  return { token: `${payload}.${sign(payload, secret)}`, expiresAt: new Date(expiresAtEpochSeconds * 1000) };
}

/** Verifies signature (constant time), expiry, purpose and that the token is for exactly the expected asset, organization and key. */
export function verifyToken(
  token: string,
  secret: string,
  now: Date,
  expected: { purpose: TokenPurpose; assetId: string; organizationId: string; storageKey: string },
): TokenVerification {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "MALFORMED" };
  const [payload, signature] = parts as [string, string];
  const expectedSig = Buffer.from(sign(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expectedSig.length || !timingSafeEqual(given, expectedSig)) return { ok: false, reason: "BAD_SIGNATURE" };
  let claims: TokenClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TokenClaims;
  } catch {
    return { ok: false, reason: "MALFORMED" };
  }
  if (typeof claims.expiresAtEpochSeconds !== "number" || typeof claims.assetId !== "string") return { ok: false, reason: "MALFORMED" };
  if (Math.floor(now.getTime() / 1000) >= claims.expiresAtEpochSeconds) return { ok: false, reason: "EXPIRED" };
  if (claims.purpose !== expected.purpose) return { ok: false, reason: "WRONG_PURPOSE" };
  if (claims.assetId !== expected.assetId || claims.organizationId !== expected.organizationId || claims.storageKey !== expected.storageKey) {
    return { ok: false, reason: "SCOPE_MISMATCH" };
  }
  return { ok: true, claims };
}

// ---------- retention arithmetic ----------

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deadline after which a failed or quarantined asset may be purged. Pure UTC millisecond arithmetic. */
export function retentionDeadline(from: Date, days: number): Date {
  if (!Number.isInteger(days) || days < 1) throw new Error("retention days must be a positive integer");
  return new Date(from.getTime() + days * DAY_MS);
}

/** True when the deadline has passed. A missing deadline never expires (the asset is kept). */
export function isRetentionElapsed(deadline: Date | null, now: Date): boolean {
  return deadline !== null && now.getTime() >= deadline.getTime();
}

// ---------- image inspection ----------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Markers that never occur in a clean photo or graphic header and signal an HTML, SVG, script or PHP polyglot.
const ACTIVE_CONTENT = [/<script/i, /<svg/i, /<html/i, /<!doctype/i, /<\?php/i, /<iframe/i, /javascript:/i, /onerror\s*=/i, /onload\s*=/i];

const fail = (reason: ImageRejectReason): ImageInspection => ({ ok: false, reason });

let crcTable: Uint32Array | undefined;
function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) crc = crcTable[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const u32 = (b: Uint8Array, o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const u16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;

function dimensionsOk(width: number, height: number): ImageRejectReason | null {
  if (width < 1 || height < 1) return "DIMENSIONS_INVALID";
  if (width > MAX_IMAGE_DIMENSION_PX || height > MAX_IMAGE_DIMENSION_PX || width * height > MAX_IMAGE_PIXELS) return "DIMENSIONS_TOO_LARGE";
  return null;
}

function parsePng(b: Uint8Array): ImageInspection {
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIdat = false;
  while (true) {
    if (offset + 12 > b.length) return fail("TRUNCATED");
    const length = u32(b, offset);
    const typeStart = offset + 4;
    const dataEnd = typeStart + 4 + length;
    if (dataEnd + 4 > b.length) return fail("TRUNCATED");
    const type = String.fromCharCode(b[typeStart]!, b[typeStart + 1]!, b[typeStart + 2]!, b[typeStart + 3]!);
    if (!/^[A-Za-z]{4}$/.test(type)) return fail("MALFORMED");
    if (crc32(b, typeStart, dataEnd) !== u32(b, dataEnd)) return fail("MALFORMED");
    if (!sawIhdr) {
      if (type !== "IHDR" || length !== 13) return fail("MALFORMED");
      width = u32(b, typeStart + 4);
      height = u32(b, typeStart + 8);
      const bad = dimensionsOk(width, height);
      if (bad) return fail(bad);
      sawIhdr = true;
    } else if (type === "IHDR") {
      return fail("MALFORMED");
    } else if (type === "IDAT") {
      sawIdat = true;
    } else if (type === "IEND") {
      if (length !== 0 || !sawIdat) return fail("MALFORMED");
      if (dataEnd + 4 !== b.length) return fail("TRAILING_DATA");
      return { ok: true, mime: "image/png", widthPx: width, heightPx: height };
    }
    offset = dataEnd + 4;
  }
}

const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function parseJpeg(b: Uint8Array): ImageInspection {
  // Must end with EOI exactly: trailing bytes after it are a classic polyglot carrier.
  if (b.length < 4 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return fail(b.length < 4 ? "TRUNCATED" : "TRAILING_DATA");
  let offset = 2;
  let size: { width: number; height: number } | null = null;
  while (offset < b.length) {
    if (b[offset] !== 0xff) return fail("MALFORMED");
    while (b[offset] === 0xff && offset < b.length) offset += 1;
    const marker = b[offset]!;
    offset += 1;
    if (marker === 0xd9) return size ? { ok: true, mime: "image/jpeg", widthPx: size.width, heightPx: size.height } : fail("MALFORMED");
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > b.length) return fail("TRUNCATED");
    const segmentLength = u16(b, offset);
    if (segmentLength < 2 || offset + segmentLength > b.length) return fail("TRUNCATED");
    if (SOF_MARKERS.has(marker)) {
      if (size || segmentLength < 8) return fail("MALFORMED");
      const height = u16(b, offset + 3);
      const width = u16(b, offset + 5);
      const bad = dimensionsOk(width, height);
      if (bad) return fail(bad);
      size = { width, height };
    }
    if (marker === 0xda) {
      // Entropy-coded data follows the scan header; the frame header must already have been seen. The trailing EOI was verified above.
      return size ? { ok: true, mime: "image/jpeg", widthPx: size.width, heightPx: size.height } : fail("MALFORMED");
    }
    offset += segmentLength;
  }
  return fail("TRUNCATED");
}

/**
 * Inspects uploaded bytes against the declared type: size ceiling, magic bytes, real decoded header dimensions, structural integrity
 * (PNG chunk CRCs and exact IEND end, JPEG frame header and EOI end) and active-content markers. The declared type must match the detected type.
 */
export function inspectImage(bytes: Uint8Array, declaredMime: string): ImageInspection {
  if (bytes.length === 0) return fail("EMPTY");
  if (bytes.length > MAX_CREATIVE_IMAGE_BYTES) return fail("TOO_LARGE");
  const declared = normalizeDeclaredMime(declaredMime);
  if (!declared) return fail("UNSUPPORTED_TYPE");

  const isPng = bytes.length >= 8 && PNG_SIGNATURE.every((v, i) => bytes[i] === v);
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (!isPng && !isJpeg) return fail("UNSUPPORTED_TYPE");
  const detected: CreativeMime = isPng ? "image/png" : "image/jpeg";
  if (detected !== declared) return fail("MIME_MISMATCH");

  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  if (ACTIVE_CONTENT.some((pattern) => pattern.test(text))) return fail("ACTIVE_CONTENT");

  return isPng ? parsePng(bytes) : parseJpeg(bytes);
}

// ---------- booking gate coverage ----------

/**
 * Whether every booking line has a current approved creative. `approvedScopes` holds the booking line id of each APPROVED version whose
 * asset is VERIFIED, or null for a booking-wide version (it covers every line). A booking with no lines is never covered.
 */
export function creativeCoverage(lineIds: readonly string[], approvedScopes: ReadonlyArray<string | null>): { covered: boolean; coveredLines: number; totalLines: number } {
  const wide = approvedScopes.some((s) => s === null);
  const specific = new Set(approvedScopes.filter((s): s is string => s !== null));
  const coveredLines = lineIds.filter((id) => wide || specific.has(id)).length;
  return { covered: lineIds.length > 0 && coveredLines === lineIds.length, coveredLines, totalLines: lineIds.length };
}

/** Booking states that accept a new creative upload. */
export const UPLOADABLE_BOOKING_STATUSES = ["CONFIRMED", "SCHEDULED", "LIVE"] as const;
export const isUploadableBookingStatus = (status: string): boolean => (UPLOADABLE_BOOKING_STATUSES as readonly string[]).includes(status);
