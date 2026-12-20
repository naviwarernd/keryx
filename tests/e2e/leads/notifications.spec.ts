import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext } from "@playwright/test";
import { db, dbInfo, insertLead } from "./helpers";

// Notification status in the admin. Synthetic leads and outbox rows only, inserted straight into the
// disposable e2e database. No email is sent to anyone: the app runs with EMAIL_MODE=log.
function seedStaff(): { name: string; value: string } {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", "staff"], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string };
}

async function signIn(context: BrowserContext) {
  const s = seedStaff();
  await context.addCookies([{ name: s.name, value: s.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
}

async function addOutbox(leadId: string, o: { kind?: string; recipientType?: string; state: string; attempts?: number; error?: string | null; createdMinutesAgo?: number }) {
  const created = new Date(Date.now() - (o.createdMinutesAgo ?? 1) * 60_000);
  const result = await db().query<{ id: string }>(
    `insert into outbox (event_key, kind, resource_id, recipient_type, state, attempt_count, next_attempt_at, last_error_code, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $7, $7) returning id`,
    [`e2e:${randomBytes(6).toString("hex")}`, o.kind ?? "LEAD_CREATED", leadId, o.recipientType ?? "STAFF", o.state, o.attempts ?? 0, created, o.error ?? null],
  );
  return result.rows[0]?.id ?? "";
}

test("lead detail shows notification status, attempts and next attempt without email addresses, and passes axe", async ({ page, context }) => {
  await signIn(context);
  const email = `notify-${randomBytes(4).toString("hex")}@example.test`;
  const lead = await insertLead({ email });
  await addOutbox(lead.id, { state: "PENDING", attempts: 1, createdMinutesAgo: 5 });
  await addOutbox(lead.id, { kind: "LEAD_ACK", recipientType: "REQUESTER", state: "FAILED", attempts: 5, error: "PROVIDER_5XX" });
  await page.goto(`/admin/leads/${lead.id}`);
  const section = page.getByRole("region", { name: "Notifications" });
  await expect(section.getByText("Pending", { exact: true })).toBeVisible();
  await expect(section.getByText("Failed", { exact: true })).toBeVisible();
  await expect(section.getByText(/5 attempts, last error PROVIDER_5XX/)).toBeVisible();
  await expect(section.getByText(/1 attempt, next attempt/)).toBeVisible();
  await expect(section.getByText(email)).toHaveCount(0);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("manual retry of a failed notification re-queues it and reports it on the lead page", async ({ page, context }) => {
  await signIn(context);
  const lead = await insertLead();
  const id = await addOutbox(lead.id, { kind: "LEAD_ACK", recipientType: "REQUESTER", state: "FAILED", attempts: 5, error: "PROVIDER_5XX" });
  await page.goto(`/admin/leads/${lead.id}`);
  await page.getByRole("region", { name: "Notifications" }).getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("status")).toContainText("Notification re-queued");
  const row = await db().query<{ state: string; attempt_count: number }>("select state, attempt_count from outbox where id = $1", [id]);
  expect(row.rows[0]?.state).not.toBe("FAILED");
  const audit = await db().query("select 1 from audit_event where entity_type = 'outbox' and entity_id = $1 and action = 'OUTBOX_RETRY_QUEUED'", [id]);
  expect(audit.rowCount).toBe(1);
});

test("overview counters and the pending over 30 minutes alert, then the outbox page lists rows without PII", async ({ page, context }) => {
  await signIn(context);
  const email = `outbox-${randomBytes(4).toString("hex")}@example.test`;
  const lead = await insertLead({ email });
  await addOutbox(lead.id, { state: "PENDING", createdMinutesAgo: 45 });
  await addOutbox(lead.id, { state: "FAILED", attempts: 5, error: "PROVIDER_4XX" });

  await page.goto("/admin");
  const heading = page.getByRole("heading", { name: "Notifications", level: 2 });
  await expect(heading).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "pending for more than 30 minutes" })).toBeVisible();
  for (const name of ["Pending", "Pending over 30 minutes", "Failed", "Sent"]) {
    await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
  }
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.goto("/admin/outbox");
  await expect(page.locator("h1")).toHaveText("Outbox");
  await expect(page.getByText(email)).toHaveCount(0);
  await expect(page.getByText("PROVIDER_4XX").first()).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.goto("/admin/outbox?state=FAILED");
  await expect(page.getByRole("button", { name: "Retry" }).first()).toBeVisible();
  await expect(page.getByText(/: Pending/)).toHaveCount(0);

  await page.goto("/admin/leads");
  await expect(page.getByText(/Email (failed|pending|sent)/).first()).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test.describe("screenshots", () => {
  test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");
  for (const width of [360, 1440]) {
    test(`notification screenshots at ${width}`, async ({ page, context }) => {
      await signIn(context);
      await page.setViewportSize({ width, height: 900 });
      const lead = await insertLead({ name: "Ama Synthetic", organization: "Synthetic Test Co", email: "ama.synthetic@example.test" });
      await addOutbox(lead.id, { state: "PENDING", attempts: 1, createdMinutesAgo: 45 });
      await addOutbox(lead.id, { kind: "LEAD_ACK", recipientType: "REQUESTER", state: "FAILED", attempts: 5, error: "PROVIDER_5XX" });
      await page.goto(`/admin/leads/${lead.id}`);
      await page.screenshot({ path: `docs/screenshots/admin-notifications-lead-${width}.png`, fullPage: true });
      await page.goto("/admin");
      await page.screenshot({ path: `docs/screenshots/admin-notifications-overview-${width}.png`, fullPage: true });
      await page.goto("/admin/outbox");
      await page.screenshot({ path: `docs/screenshots/admin-outbox-${width}.png`, fullPage: true });
    });
  }
});
