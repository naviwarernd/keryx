import type { QuoteStatus } from "./types";

/**
 * Quote state machine (docs/03 "State machines"). The same table is enforced in the database by the
 * `quote_state_machine` trigger (migration 0005), so a second writer cannot skip it.
 * DECLINED, EXPIRED and WITHDRAWN are final: they can never become ACCEPTED.
 */
export const QUOTE_TRANSITIONS: Readonly<Record<QuoteStatus, readonly QuoteStatus[]>> = {
  DRAFT: ["SENT", "WITHDRAWN"],
  SENT: ["ACCEPTED", "DECLINED", "EXPIRED", "WITHDRAWN"],
  ACCEPTED: [],
  DECLINED: [],
  EXPIRED: [],
  WITHDRAWN: [],
};

export const canTransition = (from: QuoteStatus, to: QuoteStatus): boolean => QUOTE_TRANSITIONS[from].includes(to);
export const isTerminal = (status: QuoteStatus): boolean => QUOTE_TRANSITIONS[status].length === 0;
/** Lines and terms are editable only while the quote is a draft. Later changes are a new revision. */
export const isEditable = (status: QuoteStatus): boolean => status === "DRAFT";
/** A revision can replace any quote that has left DRAFT and has no newer revision. */
export const canAmend = (status: QuoteStatus): boolean => status !== "DRAFT";
