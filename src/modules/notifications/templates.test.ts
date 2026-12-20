import { describe, expect, it } from "vitest";
import { escapeHtml, renderAcknowledgement, renderOwnerNotification } from "./templates";

describe("owner notification", () => {
  const mail = renderOwnerNotification({ reference: "KX-ABC123", leadType: "ADVERTISER", appUrl: "https://app.test/", leadId: "11111111-1111-4111-8111-111111111111" });
  it("has the reference in the subject and no contact details or brief", () => {
    expect(mail.subject).toBe("New enquiry KX-ABC123");
    expect(mail.text).toContain("https://app.test/admin/leads/11111111-1111-4111-8111-111111111111");
    expect(mail.html).not.toMatch(/<img|<script/i);
  });
});

describe("acknowledgement", () => {
  const hostile = renderAcknowledgement({ reference: "KX-1", name: `<script>alert("x")</script>\r\nBcc: a@b.c` });
  it("escapes HTML and strips control characters", () => {
    expect(hostile.html).not.toContain("<script>");
    expect(hostile.html).toContain("&lt;script&gt;");
    expect(hostile.text).not.toMatch(/[\r]/);
    expect(hostile.subject).not.toContain("script");
  });
  it("never claims booking, confirmation or reservation and promises no time", () => {
    const all = `${hostile.subject} ${hostile.text} ${hostile.html}`;
    expect(all).not.toMatch(/book|confirm|reserv|within\s+\d|hours|24|guarantee/i);
    expect(all).not.toMatch(/<img|unsubscribe|pixel/i);
  });
  it("keeps the name out of the subject", () => {
    expect(renderAcknowledgement({ reference: "KX-1", name: "Jane Roe" }).subject).not.toContain("Jane");
  });
});

it("escapeHtml escapes the five special characters", () => {
  expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
});
