import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { db, dbInfo, insertLead } from "./helpers";

function seed(kind: "staff" | "non-staff") {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", kind], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as { name: string; value: string; email: string };
}

async function signedIn(context: BrowserContext, kind: "staff" | "non-staff") {
  const s = seed(kind);
  await context.addCookies([{ name: s.name, value: s.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
  return s;
}

// Next.js adds its own role=alert route announcer, so target the page alerts only.
const alertOf = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("seeded leads are listed, filterable and searchable", async ({ page, context }) => {
  await signedIn(context, "staff");
  const tag = `Zed${Date.now()}`;
  const a = await insertLead({ name: `${tag} Advertiser`, type: "ADVERTISER" });
  const h = await insertLead({ name: `${tag} Host`, type: "HOST", state: "CONTACTED" });

  await page.goto(`/admin/leads?q=${tag}`);
  await expect(page.getByRole("table").getByRole("link", { name: a.reference })).toBeVisible();
  await expect(page.getByRole("table").getByRole("link", { name: h.reference })).toBeVisible();

  await page.goto(`/admin/leads?q=${tag}&type=HOST`);
  await expect(page.getByRole("table").getByRole("link", { name: h.reference })).toBeVisible();
  await expect(page.getByRole("table").getByRole("link", { name: a.reference })).toHaveCount(0);

  await page.goto(`/admin/leads?q=${tag}&unreadNew=true`);
  await expect(page.getByRole("table").getByRole("link", { name: a.reference })).toBeVisible();
  await expect(page.getByRole("table").getByRole("link", { name: h.reference })).toHaveCount(0);

  // The filter form works through the UI, and a search with no match gives an actionable empty state.
  await page.getByLabel(/^Search/).fill("no-such-lead-xyz");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByRole("heading", { name: "No leads match these filters" })).toBeVisible();
  await expect(page.getByRole("link", { name: "clear the filters" })).toBeVisible();
});

test("an invalid filter shows an error state", async ({ page, context }) => {
  await signedIn(context, "staff");
  await page.goto("/admin/leads?state=BOGUS");
  await expect(alertOf(page)).toContainText("These filters cannot be applied");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("pagination moves forward and back", async ({ page, context }) => {
  await signedIn(context, "staff");
  const tag = `Page${Date.now()}`;
  for (let i = 0; i < 27; i += 1) await insertLead({ name: `${tag} ${i}`, createdAt: new Date(Date.now() - i * 1000) });
  await page.goto(`/admin/leads?q=${tag}`);
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(25);
  await expect(page.getByRole("link", { name: "Previous page" })).toHaveCount(0);
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(2);
  await page.getByRole("link", { name: "Previous page" }).click();
  await expect(page.getByRole("table").locator("tbody tr")).toHaveCount(25);
});

test("staff changes state with a note, assigns, sets a follow-up; reason is enforced; unknown id is 404", async ({ page, context }) => {
  await signedIn(context, "staff");
  const l = await insertLead({ name: "Kofi Synthetic" });
  await page.goto(`/admin/leads/${l.id}`);
  await expect(page.locator("h1")).toHaveText("Kofi Synthetic");
  await expect(page.getByText("Synthetic brief for testing only.")).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel("New state").selectOption("CONTACTED");
  await page.getByRole("button", { name: "Save state" }).click();
  await expect(page.getByRole("status")).toHaveText("State updated.");

  // INVALID needs a reason.
  await page.getByLabel("New state").selectOption("INVALID");
  await page.getByRole("button", { name: "Save state" }).click();
  await expect(alertOf(page)).toContainText("A reason is required");

  await page.getByLabel("Add a note (cannot be edited later)").fill("Called, will reply on Monday.");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("status")).toHaveText("Note added.");
  await expect(page.getByText("Called, will reply on Monday.")).toBeVisible();

  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.getByRole("status")).toHaveText("Owner updated.");
  await expect(page.getByRole("button", { name: "Remove my ownership" })).toBeVisible();

  await page.getByLabel("Follow-up date").fill("2031-05-04");
  await page.getByRole("button", { name: "Save follow-up" }).click();
  await expect(page.getByRole("status")).toHaveText("Follow-up date saved.");

  await page.getByLabel("New state").selectOption("INVALID");
  await page.getByLabel(/^Reason/).fill("Synthetic spam test");
  await page.getByRole("button", { name: "Save state" }).click();
  await expect(page.getByRole("status")).toHaveText("State updated.");
  await expect(page.getByText("Lead updated: Contacted to Invalid")).toBeVisible();

  const html = await page.content();
  expect(html).not.toMatch(/ip_hash|token|secret/i);

  const missing = await page.goto("/admin/leads/00000000-0000-4000-8000-000000000000");
  expect(missing?.status()).toBe(404);
  const bad = await page.goto("/admin/leads/not-a-uuid");
  expect(bad?.status()).toBe(404);
});

test("a stale form shows the conflict message and changes nothing", async ({ page, context }) => {
  await signedIn(context, "staff");
  const l = await insertLead({ name: "Stale Synthetic" });
  await page.goto(`/admin/leads/${l.id}`);
  const other = await context.newPage();
  await other.goto(`/admin/leads/${l.id}`);
  await other.getByLabel("New state").selectOption("CONTACTED");
  await other.getByRole("button", { name: "Save state" }).click();
  await expect(other.getByRole("status")).toHaveText("State updated.");

  await page.getByLabel("New state").selectOption("CONTACTED");
  await page.getByRole("button", { name: "Save state" }).click();
  await expect(alertOf(page)).toContainText("This lead changed since you opened it");
});

test("failed notifications can be re-queued from the lead page", async ({ page, context }) => {
  await signedIn(context, "staff");
  const l = await insertLead({ name: "Outbox Synthetic" });
  await db().query(
    "insert into outbox (event_key, kind, resource_id, recipient_type, state, attempt_count, last_error_code) values ($1, 'LEAD_ACK', $2, 'REQUESTER', 'FAILED', 3, 'PROVIDER_5XX')",
    [`e2e-${l.id}`, l.id],
  );
  await page.goto(`/admin/leads/${l.id}`);
  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("status")).toContainText("Notification re-queued");
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
});

test("non-staff are denied the pages and the API", async ({ page, context }) => {
  await signedIn(context, "non-staff");
  for (const path of ["/admin", "/admin/leads"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toHaveText("Access denied");
    await expect(page.getByRole("navigation", { name: "Admin" })).toHaveCount(0);
  }
  const api = await page.request.get("/api/v1/admin/leads");
  expect(api.status()).toBe(403);
});

for (const width of [320, 360, 768, 1440]) {
  test(`admin pages have no horizontal overflow and pass axe at ${width}px`, async ({ page, context }) => {
    await signedIn(context, "staff");
    const l = await insertLead({ name: "Wide Synthetic Name With A Long Organization", organization: "Synthetic Organization With A Very Long Name Ltd" });
    await page.setViewportSize({ width, height: 900 });
    for (const path of ["/admin", "/admin/leads", `/admin/leads/${l.id}`]) {
      await page.goto(path);
      expect(await noOverflow(page), `${path} overflows at ${width}`).toBe(true);
      expect((await new AxeBuilder({ page }).analyze()).violations, path).toEqual([]);
    }
  });
}
