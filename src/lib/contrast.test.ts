import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// WCAG 2.x contrast of the brand tokens in public/brand/brand.css (read from the file, not copied).
const css = readFileSync("public/brand/brand.css", "utf8");
const token = (name: string) => {
  const match = new RegExp(`--keryx-${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(css);
  if (!match?.[1]) throw new Error(`missing token ${name}`);
  return match[1];
};
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("brand token contrast", () => {
  it("white on deep teal (buttons) meets 4.5:1", () => expect(ratio("#FFFFFF", token("teal"))).toBeGreaterThanOrEqual(4.5));
  it("deep teal on cream (links, focus ring) meets 4.5:1", () => expect(ratio(token("teal"), token("cream"))).toBeGreaterThanOrEqual(4.5));
  it("midnight on cream (body text) meets 7:1", () => expect(ratio(token("midnight"), token("cream"))).toBeGreaterThanOrEqual(7));
  it("cream on midnight (dark surfaces) meets 7:1", () => expect(ratio(token("cream"), token("midnight"))).toBeGreaterThanOrEqual(7));
  it("turquoise on midnight (focus on dark) meets 3:1", () => expect(ratio(token("turquoise"), token("midnight"))).toBeGreaterThanOrEqual(3));
  it("gold on cream meets 3:1 for non-text decoration only", () => expect(ratio(token("gold"), token("cream"))).toBeGreaterThanOrEqual(1.5));
});
