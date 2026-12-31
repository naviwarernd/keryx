// Client-safe lead enums. No drizzle, pg or server-only imports: the browser form bundles this file.
// src/db/schema/leads.ts re-exports these so the database and the form share one source of truth.

export const LEAD_TYPES = ["ADVERTISER", "HOST"] as const;
export const LEAD_STATES = ["NEW", "CONTACTED", "QUALIFIED", "WON", "LOST", "INVALID", "DUPLICATE"] as const;
export const CHANNELS = ["EMAIL", "PHONE", "WHATSAPP"] as const;
export const PRODUCT_INTERESTS = ["WALL", "SCREEN", "BOTH", "UNSURE"] as const;
/** Provisional GHS bands, no prices implied. Task 4 may refine before the form ships. */
export const BUDGET_RANGES = ["UNSURE", "UNDER_1000", "FROM_1000_TO_3000", "FROM_3000_TO_10000", "OVER_10000"] as const;
export const HOST_TYPES = ["WALL_OWNER", "DISPLAY_HOST", "BOTH"] as const;
export const AUTHORITY_CLAIMS = ["YES", "NO", "UNSURE"] as const;
/** Non-public origins of a lead. Public form leads have no source. portal_renewal is created by an ADVERTISER_ADMIN member for a booking of their organization. */
export const LEAD_SOURCES = ["portal_renewal"] as const;
