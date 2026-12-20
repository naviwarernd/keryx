import { describe, expect, it } from "vitest";
import { csvField, sanitizeCsvCell, toCsv } from "./csv";

describe("csv", () => {
  it.each(["=1+1", "+1+1", "+cmd|x", "+12345", "+1234567890123456", "+233 200000000", "+233200000000\n", "-1", "@SUM(A1)", "\tcmd", "\rcmd"])("neutralizes %j", (cell) => {
    expect(sanitizeCsvCell(cell)).toBe(`'${cell}`);
  });
  it.each(["+233200000000", "+12345678", "+123456789012345"])("keeps strict E.164 %s as text", (cell) => {
    expect(sanitizeCsvCell(cell)).toBe(cell);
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
