import type { Metadata } from "next";

/** Indexing is allowed only when APP_ENV is exactly "production". */
export function robotsFor(appEnv: string): NonNullable<Metadata["robots"]> {
  return appEnv === "production" ? { index: true, follow: true } : { index: false, follow: false };
}

/** Draft legal pages stay out of search results in every environment until the founder approves them. */
export const DRAFT_ROBOTS: NonNullable<Metadata["robots"]> = { index: false, follow: false };
