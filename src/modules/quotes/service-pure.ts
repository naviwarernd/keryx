import { randomInt } from "node:crypto";

const REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** QT- plus 8 random characters without look-alike glyphs. Revisions append -R2, -R3 and so on. */
export function generateQuoteReference(): string {
  let id = "";
  for (let i = 0; i < 8; i++) id += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return `QT-${id}`;
}
export const revisionReference = (reference: string, revision: number): string => `${reference.replace(/-R\d+$/, "")}-R${revision}`;

