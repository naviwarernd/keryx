/** Fixed texts for the creative review pages. Query codes are looked up here; nothing from the query string is printed as is. */

export const CREATIVE_ERRORS: Record<string, string> = {
  VALIDATION_ERROR: "Review the details and try again. Approval needs a clearance reference (type NOT_APPLICABLE when none applies); rejection and release need a reason.",
  VERSION_CONFLICT: "This creative changed since you opened it. The page now shows the latest state; check it and try again.",
  INVALID_TRANSITION: "That change is not allowed in the current state, or the stored file no longer matches its recorded hash.",
  FORBIDDEN: "Your staff role cannot make this change.",
  STORAGE_DISABLED: "Creative storage is switched off or not available in this environment, so nothing was changed.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
};

export const CREATIVE_NOTICES: Record<string, string> = {
  approved: "Creative approved. It replaces any earlier approved version for the same scope.",
  rejected: "Creative rejected. The advertiser must upload a new version.",
  released: "File released from quarantine with your reason recorded. It is now in review, not approved.",
  purged: "Purge finished.",
};

export const CREATIVE_STATUS_WORDS: Record<string, string> = {
  UPLOADED: "Uploaded",
  QUARANTINED: "Quarantined",
  IN_REVIEW: "In review",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  SUPERSEDED: "Superseded",
};

export const SCAN_WORDS: Record<string, string> = {
  CLEAN: "Scan clean",
  NOT_SCANNED: "Not scanned (scanner not configured)",
  INFECTED: "Scan failed (infected)",
};
