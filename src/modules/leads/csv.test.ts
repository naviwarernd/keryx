import { describe, expect, it } from "vitest";
import { csvField, sanitizeCsvCell, toCsv } from "./csv";

describe("csv", () => {
  it.each(["=1+1", "+233200000000", "-1", "@SUM(A1)", "\tcmd", "\rcmd"])("neutralizes %j", (cell) => {
    expect(sanitizeCsvCell(cell)).toBe(`'${cell}`);
  });
  it("leaves safe cells alone and blanks null", () => {
    expect(sanitizeCsvCell("Ama")).toBe("Ama");
    expect(sanitizeCsvCell("a=b")).toBe("a=b");
    expect(sanitizeCsvCell(null)).toBe("");
    expect(sanitizeCsvCell(undefined)).toBe("");
  });
  it("quotes per RFC 4180", () => {
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("a\nb")).toBe('"a\nb"');
    expect(csvField("=A,B")).toBe(`"'=A,B"`);
  });
  it("joins rows with CRLF and a trailing CRLF", () => {
    expect(toCsv(["a", "b"], [[1, "x,y"]])).toBe('a,b\r\n1,"x,y"\r\n');
  });
});
