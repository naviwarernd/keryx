/**
 * Transactional templates. Plain text plus minimal HTML. No images, no tracking, no marketing.
 * Subjects carry only the reference. The brief and contact details never appear in an email.
 */

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Strips control characters (header injection, odd rendering) and bounds length. */
function clean(value: string, max = 120): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function wrap(paragraphs: string[]): string {
  return `<!doctype html><html lang="en"><body>${paragraphs.map((p) => `<p>${p}</p>`).join("")}</body></html>`;
}

export interface OwnerNotificationInput {
  reference: string;
  leadType: string;
  appUrl: string;
  leadId: string;
}

export function renderOwnerNotification(input: OwnerNotificationInput): RenderedEmail {
  const reference = clean(input.reference, 40);
  const type = clean(input.leadType, 40);
  const link = `${input.appUrl.replace(/\/+$/, "")}/admin/leads/${encodeURIComponent(input.leadId)}`;
  const lines = [
    `A new ${type.toLowerCase()} enquiry was received (reference ${reference}).`,
    "Sign in to the admin area to read the details:",
    link,
  ];
  return {
    subject: `New enquiry ${reference}`,
    text: lines.join("\n\n") + "\n",
    html: wrap([
      escapeHtml(lines[0]!),
      escapeHtml(lines[1]!),
      `<a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`,
    ]),
  };
}

export interface AcknowledgementInput {
  reference: string;
  name: string;
}

/** Says the enquiry was received. Never claims a booking, confirmation or reservation, and gives no response time. */
export function renderAcknowledgement(input: AcknowledgementInput): RenderedEmail {
  const reference = clean(input.reference, 40);
  const name = clean(input.name, 80);
  const lines = [
    `Hello ${name},`,
    `Thank you for your enquiry. We have received it and our team will review it and reply to you. Your reference is ${reference}.`,
    "This message only acknowledges receipt. Nothing has been arranged yet.",
  ];
  return {
    subject: `We received your enquiry ${reference}`,
    text: lines.join("\n\n") + "\n",
    html: wrap(lines.map(escapeHtml)),
  };
}
