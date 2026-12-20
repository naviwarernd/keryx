import { describe, expect, it } from "vitest";
import { trustedSource } from "./client-source";

const h = (o: Record<string, string>) => new Headers(o);

describe("trustedSource", () => {
  it("prefers x-vercel-forwarded-for over x-real-ip and ignores x-forwarded-for", () => {
    expect(trustedSource(h({ "x-vercel-forwarded-for": "1.1.1.1", "x-real-ip": "2.2.2.2", "x-forwarded-for": "3.3.3.3" }))).toBe("1.1.1.1");
    expect(trustedSource(h({ "x-real-ip": "2.2.2.2" }))).toBe("2.2.2.2");
  });
  it("uses a shared bucket when no trusted header is present", () => {
    expect(trustedSource(h({ "x-forwarded-for": "3.3.3.3" }))).toBe("unknown");
  });
  it("buckets IPv6 addresses in the same /64 together", () => {
    const a = trustedSource(h({ "x-real-ip": "2001:db8:1:2:aaaa:bbbb:cccc:dddd" }));
    const b = trustedSource(h({ "x-real-ip": "2001:0db8:0001:0002::1" }));
    expect(a).toBe(b);
    expect(trustedSource(h({ "x-real-ip": "2001:db8:1:3::1" }))).not.toBe(a);
    expect(trustedSource(h({ "x-real-ip": "::1" }))).toBe("0:0:0:0::/64");
  });
});
