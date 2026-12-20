import { describe, expect, it } from "vitest";
import { parseBootstrapArgs } from "./bootstrap-args";

describe("parseBootstrapArgs", () => {
  it("refuses without an explicit identity", () => {
    expect(() => parseBootstrapArgs([])).toThrow("explicit");
  });
  it("refuses both flags", () => {
    expect(() => parseBootstrapArgs(["--user-id", "a", "--email", "b@example.test"])).toThrow("only one");
  });
  it("accepts a user id or an email", () => {
    expect(parseBootstrapArgs(["--user-id", "abc"])).toEqual({ userId: "abc" });
    expect(parseBootstrapArgs(["--email", "o@example.test"])).toEqual({ email: "o@example.test" });
  });
  it("rejects unknown flags", () => {
    expect(() => parseBootstrapArgs(["--first-user"])).toThrow();
  });
});
