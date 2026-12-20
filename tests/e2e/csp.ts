import { expect, type Page } from "@playwright/test";

/**
 * Collects Content-Security-Policy problems for a page: browser console messages that mention CSP, and
 * securitypolicyviolation events (installed before any page script runs).
 */
export async function watchCsp(page: Page): Promise<() => string[]> {
  const problems: string[] = [];
  page.on("console", (message) => {
    const text = message.text();
    if (/content security policy|refused to (load|execute|apply|connect|frame)/i.test(text)) problems.push(`console: ${text}`);
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __cspViolations: string[] };
    w.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.__cspViolations.push(`${e.violatedDirective} blocked ${e.blockedURI || "inline"} (${e.sourceFile ?? ""}:${e.lineNumber})`);
    });
  });
  return () => problems;
}

/** Visits the path, waits for the network to settle and fails on any CSP problem. */
export async function expectNoCspViolations(page: Page, path: string, collected: () => string[], interact?: () => Promise<void>): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  if (interact) await interact();
  const events = await page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []);
  expect([...collected(), ...events], `CSP problems on ${path}`).toEqual([]);
}
