import type { READINESS_REQUIREMENTS } from "@/db/schema/catalog";

/**
 * Requirements that must be VERIFIED (and unexpired) or explicitly NOT_REQUIRED with a reason before a
 * placement can be published. Never defaulted: an absent record counts as missing.
 */
export const REQUIRED_REQUIREMENTS = [
  "RIGHTS",
  "OWNER_AUTHORITY",
  "MMDA_APPROVAL",
  "ROAD_CLEARANCE",
  "SAFETY",
  "INSURANCE",
] as const satisfies readonly (typeof READINESS_REQUIREMENTS)[number][];

export const MAX_REASON_LENGTH = 300;
export const PUBLIC_PAGE_SIZE = 24;
export const PUBLIC_MAX_PAGE_SIZE = 48;
