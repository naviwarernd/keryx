import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { getEnv, getCreativeStorageMode } from "@/lib/env";
import { selectCreativeStorageAdapter, selectMalwareScanner } from "@/lib/adapters";
import { notConfiguredScanner, testScanner } from "./scanner";
import { MemoryMediaStore } from "./storage";
import type { MalwareScanner, PrivateMediaStore } from "./types";

/**
 * Wires the creative ports from configuration. Returns null when storage is off or when the configured adapter is not implemented:
 * the Vercel Blob adapter is NOT implemented (ADR 0010), so vercel-blob mode fails closed (typed 503) instead of guessing that API.
 * The in-memory test adapter is a process singleton (APP_ENV development or test only, see selectCreativeStorageAdapter).
 */
export type CreativeRuntime = { store: PrivateMediaStore; scanner: MalwareScanner };
export type CreativeConfig = { retentionDays: number; uploadTokenTtlSeconds: number };

// One store per Node process even when Route Handlers and Server Actions are bundled separately (each bundle has its own module instance).
const globalStore = globalThis as typeof globalThis & { __keryxCreativeMemoryStore?: MemoryMediaStore | null };

export function getCreativeRuntime(): CreativeRuntime | null {
  const mode = getCreativeStorageMode();
  if (mode === "invalid") return null;
  const env = getEnv();
  const adapter = selectCreativeStorageAdapter({ APP_ENV: env.APP_ENV, CREATIVE_STORAGE_MODE: mode });
  if (adapter !== "test") return null;
  let memory = globalStore.__keryxCreativeMemoryStore ?? null;
  if (!memory) {
    const base = env.RATE_LIMIT_HMAC_SECRET ?? randomBytes(32).toString("hex");
    memory = new MemoryMediaStore(createHash("sha256").update(`creative-upload-token:${base}`).digest("hex"));
    globalStore.__keryxCreativeMemoryStore = memory;
  }
  return { store: memory, scanner: selectMalwareScanner({ APP_ENV: env.APP_ENV, CREATIVE_STORAGE_MODE: mode }) === "test" ? testScanner : notConfiguredScanner };
}

export function getCreativeConfig(): CreativeConfig {
  const env = getEnv();
  return { retentionDays: env.CREATIVE_QUARANTINE_RETENTION_DAYS, uploadTokenTtlSeconds: env.CREATIVE_UPLOAD_TOKEN_TTL_SECONDS };
}

/** Test helper: forget the in-memory store (and its objects). */
export function resetCreativeRuntimeForTests(): void {
  globalStore.__keryxCreativeMemoryStore = null;
}
