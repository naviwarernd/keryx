/** Fixed wording for the delivery admin pages. Codes come from the query string and are looked up here; free text never is. */
export const DELIVERY_NOTICES: Record<string, string> = {
  "device-mapped": "Device mapping saved.",
  "creative-mapped": "Creative mapping saved.",
  "mapping-deactivated": "Mapping deactivated.",
  "evidence-accepted": "Evidence accepted. It can no longer change.",
  "evidence-rejected": "Evidence rejected.",
  "draft-created": "Report draft created. Review it, then publish.",
  "report-published": "Report published. Members of the organization can now see it.",
};

export const DELIVERY_ERRORS: Record<string, string> = {
  VALIDATION_ERROR: "Review the details and try again.",
  VERSION_CONFLICT: "This record changed since you loaded it. Reload the page and try again.",
  INVALID_TRANSITION: "That change is not allowed in the current state.",
  FORBIDDEN: "You do not have access to do that.",
};

export const EVIDENCE_KIND_WORDS: Record<string, string> = { WALL_POSTED: "Posted", WALL_INSPECTION: "Inspection", WALL_REMOVED: "Removed" };
