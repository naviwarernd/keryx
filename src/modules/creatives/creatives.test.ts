import { describe, expect, it } from "vitest";
import { selectCreativeStorageAdapter, selectMalwareScanner, TestAdapterInProductionError } from "@/lib/adapters";
import { EnvError, getCreativeStorageMode, parseEnv } from "@/lib/env";
import { HTML_BYTES, makeJpeg, makePng, pngChunk, SVG_AS_PNG } from "./fixtures";
import {
  checkDeclaration,
  generateStorageKey,
  inspectImage,
  isRetentionElapsed,
  isValidStorageKey,
  issueToken,
  normalizeDeclaredMime,
  retentionDeadline,
  sha256Equal,
  sha256Hex,
  verifyToken,
} from "./pure";
import { EICAR_TEST_STRING, notConfiguredScanner, testScanner } from "./scanner";
import { MemoryMediaStore } from "./storage";
import { MAX_CREATIVE_IMAGE_BYTES } from "./types";

const SECRET = "s".repeat(40);
const NOW = new Date("2026-03-01T10:00:00Z");
const ids = { assetId: "11111111-1111-4111-8111-111111111111", organizationId: "22222222-2222-4222-8222-222222222222", storageKey: "cr/" + "A".repeat(43) };

describe("MIME allowlist and declaration", () => {
  it("accepts only JPEG and PNG, ignoring case and parameters", () => {
    expect(normalizeDeclaredMime("IMAGE/PNG; charset=binary")).toBe("image/png");
    expect(normalizeDeclaredMime("image/jpeg")).toBe("image/jpeg");
    for (const bad of ["image/svg+xml", "text/html", "video/mp4", "application/pdf", "image/gif", "image/webp", "application/octet-stream", ""]) {
      expect(normalizeDeclaredMime(bad)).toBeNull();
    }
  });

  it("validates declared size against 10 MB and refuses MP4 and zero or fractional sizes", () => {
    expect(checkDeclaration("image/png", 1)).toEqual({ ok: true, mime: "image/png" });
    expect(checkDeclaration("image/png", MAX_CREATIVE_IMAGE_BYTES)).toEqual({ ok: true, mime: "image/png" });
    expect(checkDeclaration("image/png", MAX_CREATIVE_IMAGE_BYTES + 1)).toEqual({ ok: false, reason: "TOO_LARGE" });
    expect(checkDeclaration("image/png", 0)).toEqual({ ok: false, reason: "EMPTY" });
    expect(checkDeclaration("image/png", 1.5)).toEqual({ ok: false, reason: "SIZE_INVALID" });
    expect(checkDeclaration("image/png", Number.MAX_SAFE_INTEGER + 10)).toEqual({ ok: false, reason: "SIZE_INVALID" });
    expect(checkDeclaration("video/mp4", 1000)).toEqual({ ok: false, reason: "UNSUPPORTED_TYPE" });
  });
});

describe("inspectImage: valid files", () => {
  it("reads real PNG dimensions from IHDR", () => {
    expect(inspectImage(makePng(640, 480), "image/png")).toEqual({ ok: true, mime: "image/png", widthPx: 640, heightPx: 480 });
  });
  it("reads real JPEG dimensions from the frame header", () => {
    expect(inspectImage(makeJpeg(1200, 628), "image/jpeg")).toEqual({ ok: true, mime: "image/jpeg", widthPx: 1200, heightPx: 628 });
  });
  it("tolerates harmless ancillary PNG chunks", () => {
    const png = makePng(2, 2, [pngChunk("tEXt", Buffer.from("Comment\0hello"))]);
    expect(inspectImage(png, "image/png").ok).toBe(true);
  });
});

describe("inspectImage: malicious and malformed fixtures", () => {
  const reason = (bytes: Uint8Array, mime: string) => {
    const r = inspectImage(bytes, mime);
    return r.ok ? "OK" : r.reason;
  };

  it("rejects zero-byte and oversize files", () => {
    expect(reason(new Uint8Array(0), "image/png")).toBe("EMPTY");
    expect(reason(new Uint8Array(MAX_CREATIVE_IMAGE_BYTES + 1), "image/png")).toBe("TOO_LARGE");
  });
  it("rejects SVG and HTML presented as PNG or JPEG", () => {
    expect(reason(SVG_AS_PNG, "image/png")).toBe("UNSUPPORTED_TYPE");
    expect(reason(HTML_BYTES, "image/jpeg")).toBe("UNSUPPORTED_TYPE");
  });
  it("rejects a declared SVG, HTML or MP4 type before reading bytes", () => {
    expect(reason(makePng(), "image/svg+xml")).toBe("UNSUPPORTED_TYPE");
    expect(reason(makePng(), "text/html")).toBe("UNSUPPORTED_TYPE");
    expect(reason(makePng(), "video/mp4")).toBe("UNSUPPORTED_TYPE");
  });
  it("rejects a spoofed type (PNG bytes declared JPEG and the reverse)", () => {
    expect(reason(makePng(), "image/jpeg")).toBe("MIME_MISMATCH");
    expect(reason(makeJpeg(), "image/png")).toBe("MIME_MISMATCH");
  });
  it("rejects an executable and a PDF with a PNG label", () => {
    expect(reason(Buffer.from("MZ\x90\x00\x03\x00\x00\x00"), "image/png")).toBe("UNSUPPORTED_TYPE");
    expect(reason(Buffer.from("%PDF-1.7\n"), "image/png")).toBe("UNSUPPORTED_TYPE");
  });
  it("rejects truncated PNG and JPEG", () => {
    const png = makePng();
    expect(reason(png.subarray(0, 8), "image/png")).toBe("TRUNCATED");
    expect(reason(png.subarray(0, png.length - 5), "image/png")).toBe("TRUNCATED");
    expect(reason(makeJpeg().subarray(0, 12), "image/jpeg")).not.toBe("OK");
    expect(reason(Buffer.from([0xff, 0xd8, 0xff]), "image/jpeg")).toBe("TRUNCATED");
  });
  it("rejects a PNG with a corrupted chunk CRC", () => {
    const png = Buffer.from(makePng());
    png[20] = png[20]! ^ 0xff; // inside IHDR data
    expect(reason(png, "image/png")).toBe("MALFORMED");
  });
  it("rejects oversize and zero dimensions", () => {
    expect(reason(makePng(20_000, 10), "image/png")).toBe("DIMENSIONS_TOO_LARGE");
    expect(reason(makePng(9_000, 9_000), "image/png")).toBe("DIMENSIONS_TOO_LARGE");
    expect(reason(makePng(0, 5), "image/png")).toBe("DIMENSIONS_INVALID");
    expect(reason(makeJpeg(0, 5), "image/jpeg")).toBe("DIMENSIONS_INVALID");
    expect(reason(makeJpeg(65_535, 65_535), "image/jpeg")).toBe("DIMENSIONS_TOO_LARGE");
  });
  it("rejects data after PNG IEND or JPEG EOI (polyglot carriers)", () => {
    expect(reason(Buffer.concat([makePng(), Buffer.from("PK\x03\x04")]), "image/png")).toBe("TRAILING_DATA");
    expect(reason(Buffer.concat([makeJpeg(), Buffer.from("PK\x03\x04")]), "image/jpeg")).toBe("TRAILING_DATA");
  });
  it("rejects an HTML or script polyglot hidden in a valid PNG text chunk", () => {
    const poly = makePng(2, 2, [pngChunk("tEXt", Buffer.from("x\0<script>alert(1)</script>"))]);
    expect(reason(poly, "image/png")).toBe("ACTIVE_CONTENT");
    const svgPoly = makePng(2, 2, [pngChunk("tEXt", Buffer.from('x\0<svg onload="x">'))]);
    expect(reason(svgPoly, "image/png")).toBe("ACTIVE_CONTENT");
  });
  it("rejects a PNG whose first chunk is not IHDR and one missing IDAT", () => {
    const sig = makePng().subarray(0, 8);
    expect(reason(Buffer.concat([sig, pngChunk("tEXt", Buffer.from("a\0b")), pngChunk("IEND", Buffer.alloc(0))]), "image/png")).toBe("MALFORMED");
    expect(reason(Buffer.concat([sig, pngChunk("IHDR", makePng().subarray(16, 29)), pngChunk("IEND", Buffer.alloc(0))]), "image/png")).toBe("MALFORMED");
  });
  it("rejects a JPEG with no frame header", () => {
    expect(reason(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), "image/jpeg")).toBe("MALFORMED");
  });
});

describe("sha256 and storage keys", () => {
  it("hashes deterministically and compares in constant time", () => {
    const h = sha256Hex(Buffer.from("abc"));
    expect(h).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Equal(h, h)).toBe(true);
    expect(sha256Equal(h, sha256Hex(Buffer.from("abd")))).toBe(false);
    expect(sha256Equal(h, "zz")).toBe(false);
  });
  it("generates opaque, unique, validated keys with no identifying content", () => {
    const keys = new Set(Array.from({ length: 200 }, () => generateStorageKey()));
    expect(keys.size).toBe(200);
    for (const key of keys) {
      expect(isValidStorageKey(key)).toBe(true);
      expect(key).toMatch(/^cr\/[A-Za-z0-9_-]+$/); // no dots, extension, path or separators beyond the fixed prefix
    }
    for (const bad of ["", "cr/short", "../etc/passwd", "cr/" + "A".repeat(43) + "/x", "x/" + "A".repeat(43), "cr/" + "A".repeat(42) + "."]) {
      expect(isValidStorageKey(bad)).toBe(false);
    }
  });
});

describe("scoped tokens", () => {
  const claims = { purpose: "upload" as const, ...ids, mime: "image/png" as const, maxBytes: 1000, now: NOW, ttlSeconds: 600 };
  const expected = { purpose: "upload" as const, ...ids };

  it("round trips within its scope and lifetime", () => {
    const { token, expiresAt } = issueToken(claims, SECRET);
    expect(expiresAt.getTime() - NOW.getTime()).toBe(600_000);
    const result = verifyToken(token, SECRET, new Date(NOW.getTime() + 599_000), expected);
    expect(result.ok).toBe(true);
  });
  it("expires exactly at the deadline", () => {
    const { token } = issueToken(claims, SECRET);
    expect(verifyToken(token, SECRET, new Date(NOW.getTime() + 600_000), expected)).toEqual({ ok: false, reason: "EXPIRED" });
  });
  it("caps the lifetime at 15 minutes", () => {
    expect(issueToken({ ...claims, ttlSeconds: 86_400 }, SECRET).expiresAt.getTime() - NOW.getTime()).toBe(900_000);
  });
  it("rejects another asset, organization, key or purpose", () => {
    const { token } = issueToken(claims, SECRET);
    const at = new Date(NOW.getTime() + 1000);
    expect(verifyToken(token, SECRET, at, { ...expected, assetId: "33333333-3333-4333-8333-333333333333" })).toEqual({ ok: false, reason: "SCOPE_MISMATCH" });
    expect(verifyToken(token, SECRET, at, { ...expected, organizationId: "33333333-3333-4333-8333-333333333333" })).toEqual({ ok: false, reason: "SCOPE_MISMATCH" });
    expect(verifyToken(token, SECRET, at, { ...expected, storageKey: "cr/" + "B".repeat(43) })).toEqual({ ok: false, reason: "SCOPE_MISMATCH" });
    expect(verifyToken(token, SECRET, at, { ...expected, purpose: "download" })).toEqual({ ok: false, reason: "WRONG_PURPOSE" });
  });
  it("rejects tampering, a different secret and garbage", () => {
    const { token } = issueToken(claims, SECRET);
    const [payload, sig] = token.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), maxBytes: 99_999_999 })).toString("base64url");
    const at = new Date(NOW.getTime() + 1000);
    expect(verifyToken(`${forged}.${sig}`, SECRET, at, expected)).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
    expect(verifyToken(token, "x".repeat(40), at, expected)).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
    for (const junk of ["", "abc", "a.b.c", "."]) expect(verifyToken(junk, SECRET, at, expected).ok).toBe(false);
  });
  it("refuses a short secret", () => {
    expect(() => issueToken(claims, "short")).toThrow();
  });
});

describe("retention arithmetic", () => {
  it("adds whole days in UTC", () => {
    expect(retentionDeadline(new Date("2026-03-01T10:00:00Z"), 14).toISOString()).toBe("2026-03-15T10:00:00.000Z");
    expect(retentionDeadline(new Date("2026-02-20T00:00:00Z"), 10).toISOString()).toBe("2026-03-02T00:00:00.000Z");
  });
  it("rejects non-positive or fractional days", () => {
    for (const d of [0, -1, 1.5, Number.NaN]) expect(() => retentionDeadline(NOW, d)).toThrow();
  });
  it("is elapsed at and after the deadline, and never for a missing deadline", () => {
    const deadline = new Date("2026-03-15T10:00:00Z");
    expect(isRetentionElapsed(deadline, new Date("2026-03-15T09:59:59Z"))).toBe(false);
    expect(isRetentionElapsed(deadline, deadline)).toBe(true);
    expect(isRetentionElapsed(null, new Date("2100-01-01"))).toBe(false);
  });
});

describe("memory store and scanner adapters", () => {
  const upload = (store: MemoryMediaStore, over: Partial<{ token: string; assetId: string; organizationId: string; storageKey: string; bytes: Uint8Array; now: Date }> = {}) =>
    store.clientUpload({ token: "", ...ids, bytes: makePng(), now: new Date(NOW.getTime() + 1000), ...over });

  it("accepts a direct upload only with a matching, unexpired token and enforces the size ceiling", async () => {
    const store = new MemoryMediaStore(SECRET);
    const target = await store.createUploadTarget({ ...ids, mime: "image/png", maxBytes: 200, now: NOW, ttlSeconds: 600 });
    expect(await store.head(ids.storageKey)).toBeNull();
    expect(upload(store, { token: target.token, organizationId: "33333333-3333-4333-8333-333333333333" }).ok).toBe(false);
    expect(upload(store, { token: target.token, storageKey: "cr/" + "B".repeat(43) }).ok).toBe(false);
    expect(upload(store, { token: target.token, now: new Date(NOW.getTime() + 601_000) })).toEqual({ ok: false, reason: "EXPIRED" });
    expect(upload(store, { token: target.token, bytes: new Uint8Array(201) })).toEqual({ ok: false, reason: "TOO_LARGE" });
    expect(store.size).toBe(0);
    const png = makePng();
    expect(upload(store, { token: target.token, bytes: png }).ok).toBe(true);
    expect(await store.head(ids.storageKey)).toEqual({ sizeBytes: png.length });
    expect(Buffer.from((await store.read(ids.storageKey, 1000))!)).toEqual(png);
    expect(await store.read(ids.storageKey, 5)).toBeNull();
    await store.delete(ids.storageKey);
    await store.delete(ids.storageKey);
    expect(await store.head(ids.storageKey)).toBeNull();
  });

  it("scanner: test adapter flags EICAR, not-configured never reports clean", async () => {
    expect((await testScanner.scan(makePng())).status).toBe("CLEAN");
    expect((await testScanner.scan(Buffer.from(EICAR_TEST_STRING))).status).toBe("INFECTED");
    expect((await notConfiguredScanner.scan(makePng())).status).toBe("NOT_CONFIGURED");
  });
});

describe("CREATIVE_STORAGE_MODE env and adapter selection", () => {
  const prod = { APP_ENV: "production", APP_URL: "https://example.test", NEXT_PUBLIC_SITE_URL: "https://example.test", EMAIL_MODE: "resend", RESEND_API_KEY: "k", EMAIL_FROM: "a@example.test", LEAD_NOTIFICATION_TO: "b@example.test" };
  const blob = { BLOB_STORE_ID: "store", BLOB_READ_WRITE_TOKEN: "tok", BLOB_WEBHOOK_PUBLIC_KEY: "pub" };

  it("defaults to off with sane retention and MP4 refused", () => {
    const env = parseEnv({});
    expect(env.CREATIVE_STORAGE_MODE).toBe("off");
    expect(env.CREATIVE_ALLOW_MP4).toBe(false);
    expect(env.CREATIVE_QUARANTINE_RETENTION_DAYS).toBe(14);
    expect(env.CREATIVE_UPLOAD_TOKEN_TTL_SECONDS).toBe(600);
  });
  it("rejects an unknown mode, CREATIVE_ALLOW_MP4=true and out-of-range numbers", () => {
    expect(() => parseEnv({ CREATIVE_STORAGE_MODE: "s3" })).toThrow(EnvError);
    expect(() => parseEnv({ CREATIVE_ALLOW_MP4: "true" })).toThrow(/CREATIVE_ALLOW_MP4/);
    expect(() => parseEnv({ CREATIVE_QUARANTINE_RETENTION_DAYS: "0" })).toThrow(EnvError);
    expect(() => parseEnv({ CREATIVE_UPLOAD_TOKEN_TTL_SECONDS: "3600" })).toThrow(EnvError);
  });
  it("refuses the test mode in production and preview, allows it in development and test", () => {
    expect(() => parseEnv({ ...prod, CREATIVE_STORAGE_MODE: "test" })).toThrow(/CREATIVE_STORAGE_MODE/);
    expect(() => parseEnv({ APP_ENV: "preview", CREATIVE_STORAGE_MODE: "test" })).toThrow(/CREATIVE_STORAGE_MODE/);
    for (const APP_ENV of ["development", "test"]) expect(parseEnv({ APP_ENV, CREATIVE_STORAGE_MODE: "test" }).CREATIVE_STORAGE_MODE).toBe("test");
  });
  it("requires every BLOB_* credential for vercel-blob, including in production", () => {
    expect(() => parseEnv({ ...prod, CREATIVE_STORAGE_MODE: "vercel-blob" })).toThrow(/BLOB_STORE_ID/);
    expect(() => parseEnv({ ...prod, CREATIVE_STORAGE_MODE: "vercel-blob", BLOB_STORE_ID: "s" })).toThrow(/BLOB_READ_WRITE_TOKEN/);
    expect(parseEnv({ ...prod, CREATIVE_STORAGE_MODE: "vercel-blob", ...blob }).CREATIVE_STORAGE_MODE).toBe("vercel-blob");
  });
  it("getCreativeStorageMode fails closed", () => {
    expect(getCreativeStorageMode({})).toBe("off");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "" })).toBe("off");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "off" })).toBe("off");
    // Set but unrecognised or disallowed values never read as "off", so the manual override stays disabled.
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "TEST" })).toBe("invalid");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "garbage" })).toBe("invalid");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "test", APP_ENV: "production" })).toBe("invalid");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "test", APP_ENV: "preview" })).toBe("invalid");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "test", APP_ENV: "test" })).toBe("test");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "test" })).toBe("test");
    expect(getCreativeStorageMode({ CREATIVE_STORAGE_MODE: "vercel-blob" })).toBe("vercel-blob");
  });
  it("adapter selectors refuse the test adapter outside development and test", () => {
    expect(selectCreativeStorageAdapter({ APP_ENV: "production", CREATIVE_STORAGE_MODE: "off" })).toBeNull();
    expect(() => selectCreativeStorageAdapter({ APP_ENV: "production", CREATIVE_STORAGE_MODE: "test" })).toThrow(TestAdapterInProductionError);
    expect(() => selectCreativeStorageAdapter({ APP_ENV: "preview", CREATIVE_STORAGE_MODE: "test" })).toThrow(TestAdapterInProductionError);
    expect(selectCreativeStorageAdapter({ APP_ENV: "test", CREATIVE_STORAGE_MODE: "test" })).toBe("test");
    expect(selectCreativeStorageAdapter({ APP_ENV: "production", CREATIVE_STORAGE_MODE: "vercel-blob" })).toBe("vercel-blob");
    expect(selectMalwareScanner({ APP_ENV: "test", CREATIVE_STORAGE_MODE: "test" })).toBe("test");
    expect(selectMalwareScanner({ APP_ENV: "production", CREATIVE_STORAGE_MODE: "vercel-blob" })).toBe("not-configured");
    expect(selectMalwareScanner({ APP_ENV: "production", CREATIVE_STORAGE_MODE: "off" })).toBe("not-configured");
  });
});

describe("creativeCoverage (B5 gate)", () => {
  it("a booking-wide approval covers every line, a line approval only its line, no lines never covers", async () => {
    const { creativeCoverage } = await import("./pure");
    expect(creativeCoverage(["a", "b"], [null]).covered).toBe(true);
    expect(creativeCoverage(["a", "b"], ["a"])).toEqual({ covered: false, coveredLines: 1, totalLines: 2 });
    expect(creativeCoverage(["a", "b"], ["a", "b"]).covered).toBe(true);
    expect(creativeCoverage(["a"], []).covered).toBe(false);
    expect(creativeCoverage([], [null]).covered).toBe(false);
  });

  it("only CONFIRMED, SCHEDULED and LIVE bookings accept uploads", async () => {
    const { isUploadableBookingStatus } = await import("./pure");
    expect(["CONFIRMED", "SCHEDULED", "LIVE"].every(isUploadableBookingStatus)).toBe(true);
    expect(["COMPLETED", "CANCELLED", "", "live"].some(isUploadableBookingStatus)).toBe(false);
  });
});
