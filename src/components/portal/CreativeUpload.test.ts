import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CreativeUpload, precheck } from "./CreativeUpload";

describe("CreativeUpload", () => {
  it("shows the honest disabled copy and no file input when uploads are not enabled", () => {
    const html = renderToStaticMarkup(createElement(CreativeUpload, { bookingId: "b", uploadsOpen: false }));
    expect(html).toContain("Uploads are not enabled yet.");
    expect(html).not.toContain("type=\"file\"");
  });

  it("pre-checks type and size on the client (the server enforces them again)", () => {
    expect(precheck(undefined)).toMatch(/Choose/);
    expect(precheck({ type: "image/svg+xml", size: 10 })).toMatch(/JPEG and PNG/);
    expect(precheck({ type: "video/mp4", size: 10 })).toMatch(/JPEG and PNG/);
    expect(precheck({ type: "image/png", size: 0 })).toMatch(/empty/);
    expect(precheck({ type: "image/png", size: 10 * 1024 * 1024 + 1 })).toMatch(/10 MB/);
    expect(precheck({ type: "image/png", size: 100 })).toBeNull();
    expect(precheck({ type: "image/jpeg", size: 100 })).toBeNull();
  });
});
