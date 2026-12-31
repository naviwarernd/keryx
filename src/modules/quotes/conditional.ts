import { CONDITIONAL_LABEL } from "./types";

export { CONDITIONAL_LABEL };

export type LineEligibility = { placementId: string | null; eligible: boolean };

/**
 * A line is conditional when it names no placement (a prospect) or its placement is not eligible for
 * commitments (not published and READY, or an approval is missing, expired or revoked). Fail closed.
 */
export const isLineConditional = (line: LineEligibility): boolean => line.placementId === null || !line.eligible;

/** A quote is conditional when any line is. An empty quote is not conditional, but it cannot be sent either. */
export const isQuoteConditional = (lines: readonly LineEligibility[]): boolean => lines.some(isLineConditional);

export const conditionalLabel = (conditional: boolean): string | null => (conditional ? CONDITIONAL_LABEL : null);
