import type { LEAD_STATES } from "./constants";

export type LeadState = (typeof LEAD_STATES)[number];

/** Forward and terminal moves from design.md. Reopening is handled separately (needs a reason). */
const FORWARD: Record<LeadState, readonly LeadState[]> = {
  NEW: ["CONTACTED", "INVALID", "DUPLICATE"],
  CONTACTED: ["QUALIFIED", "INVALID", "DUPLICATE"],
  QUALIFIED: ["WON", "LOST", "INVALID", "DUPLICATE"],
  WON: [],
  LOST: [],
  INVALID: [],
  DUPLICATE: [],
};

/** States an ADMIN may reopen to NEW. */
export const REOPENABLE: readonly LeadState[] = ["LOST", "INVALID", "DUPLICATE"];

/** Target states that always need a written reason. */
const REASON_REQUIRED: readonly LeadState[] = ["LOST", "INVALID", "DUPLICATE"];

export const MAX_REASON_LENGTH = 500;

export type TransitionCheck = { ok: true } | { ok: false; code: "INVALID_TRANSITION" | "REASON_REQUIRED"; message: string };

export function checkTransition(from: LeadState, to: LeadState, reason: string | null | undefined): TransitionCheck {
  const hasReason = typeof reason === "string" && reason.trim().length > 0;
  const reopen = to === "NEW" && REOPENABLE.includes(from);
  if (!reopen && !FORWARD[from].includes(to)) {
    return { ok: false, code: "INVALID_TRANSITION", message: `A lead in ${from} cannot move to ${to}.` };
  }
  if ((reopen || REASON_REQUIRED.includes(to)) && !hasReason) {
    return { ok: false, code: "REASON_REQUIRED", message: "A reason is required for this change." };
  }
  return { ok: true };
}

export function allowedTargets(from: LeadState): LeadState[] {
  return [...FORWARD[from], ...(REOPENABLE.includes(from) ? (["NEW"] as LeadState[]) : [])];
}
