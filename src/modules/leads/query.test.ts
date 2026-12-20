import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, escapeLike, MAX_SEARCH_LENGTH, parseFilters, parseLeadListQuery } from "./query";

const id = "123e4567-e89b-12d3-a456-426614174000";
const params = (s: string) => new URLSearchParams(s);

describe("lead query", () => {
  it("defaults to 25 and clamps to 25..100", () => {
    expect(parseLeadListQuery(params(""))).toMatchObject({ ok: true, data: { limit: 25 } });
    expect(parseLeadListQuery(params("limit=5"))).toMatchObject({ data: { limit: 25 } });
    expect(parseLeadListQuery(params("limit=60"))).toMatchObject({ data: { limit: 60 } });
    expect(parseLeadListQuery(params("limit=5000"))).toMatchObject({ data: { limit: 100 } });
    expect(parseLeadListQuery(params("limit=abc")).ok).toBe(false);
  });
  it("validates enums and trims and bounds q", () => {
    expect(parseFilters(params("state=BOGUS")).ok).toBe(false);
    expect(parseFilters(params("type=HOST&state=NEW&q=%20ama%20"))).toMatchObject({ ok: true, data: { type: "HOST", state: "NEW", q: "ama" } });
    expect(parseFilters(params(`q=${"a".repeat(MAX_SEARCH_LENGTH + 1)}`)).ok).toBe(false);
    expect(parseFilters(params("search=zed"))).toMatchObject({ data: { q: "zed" } });
    expect(parseFilters(params("q=%20%20"))).toMatchObject({ ok: true, data: {} });
  });
  it("rejects unreadNew with a conflicting state", () => {
    expect(parseFilters(params("unreadNew=true&state=WON")).ok).toBe(false);
    expect(parseFilters(params("unreadNew=true&state=NEW")).ok).toBe(true);
  });
  it("round-trips cursors and rejects garbage", () => {
    const c = { ts: "2026-01-02T03:04:05.123456Z", id };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from(JSON.stringify(["x", id])).toString("base64url"))).toBeNull();
    expect(decodeCursor(Buffer.from(JSON.stringify(["2026-01-02T03:04:05Z", "1; drop"])).toString("base64url"))).toBeNull();
    expect(parseLeadListQuery(params("cursor=zzz"))).toMatchObject({ ok: false });
  });
  it("escapes LIKE wildcards", () => {
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
  });
});
