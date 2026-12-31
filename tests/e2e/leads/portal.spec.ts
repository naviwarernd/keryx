import AxeBuilder from "@axe-core/playwright";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { db, dbInfo } from "./helpers";

// Release B2 against the built app (ENABLE_PILOT_PORTAL=true, APP_ENV=test) and its disposable database.
// Google is never contacted: sessions are seeded with the APP_ENV=test helper. All data is synthetic.
type Seeded = { name: string; value: string; email: string };

function seed(kind: "staff" | "non-staff" | "unverified", email?: string): Seeded {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", kind, ...(email ? [email] : [])], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as Seeded;
}

async function contextFor(browser: Browser, kind: "staff" | "non-staff" | "unverified", email?: string): Promise<{ context: BrowserContext; seeded: Seeded }> {
  const seeded = seed(kind, email);
  const context = await browser.newContext({ baseURL: dbInfo().origin });
  await context.addCookies([{ name: seeded.name, value: seeded.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
  return { context, seeded };
}

const unique = (prefix: string) => `${prefix}-${randomBytes(4).toString("hex")}`;

async function blocking(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return results.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}: ${v.help}`);
}

/** Staff creates an organization through the UI and returns its detail path. */
async function createOrg(page: Page, name: string): Promise<string> {
  await page.goto("/admin/organizations");
  await page.getByLabel("Display name").fill(name);
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return new URL(page.url()).pathname;
}

/** Staff invites an email and returns the one-time link shown on the page. */
async function invite(page: Page, orgPath: string, email: string, role: "ADVERTISER_VIEWER" | "ADVERTISER_ADMIN" = "ADVERTISER_VIEWER"): Promise<string> {
  await page.goto(orgPath);
  await page.getByLabel(/Email address/).fill(email);
  await page.getByLabel("Role").selectOption(role);
  await page.getByRole("button", { name: "Create invitation" }).click();
  const link = await page.getByTestId("invitation-link").inputValue();
  expect(link).toMatch(/\/portal\/accept#token=[A-Za-z0-9_-]{20,}$/);
  return link;
}

test.describe.configure({ mode: "serial" });

test("staff creates an organization and an invitation, the invitee accepts once and sees /portal", async ({ browser }) => {
  const staff = await contextFor(browser, "staff");
  const staffPage = await staff.context.newPage();
  const orgName = unique("Synthetic Advertiser");
  const orgPath = await createOrg(staffPage, orgName);

  // The admin nav shows Organizations because the flag is on.
  await expect(staffPage.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Organizations" })).toBeVisible();

  const inviteeEmail = `${unique("invitee")}@example.test`;
  const link = await invite(staffPage, orgPath, inviteeEmail);
  await expect(staffPage.getByText(`Invitation created for ${inviteeEmail}`)).toBeVisible();
  // The token is in the DB only as a hash, and the page never shows it again after reload.
  await staffPage.reload();
  await expect(staffPage.getByTestId("invitation-link")).toHaveCount(0);
  await expect(staffPage.getByText(inviteeEmail).first()).toBeVisible();
  const token = link.split("#token=")[1] ?? "";
  const stored = await db().query<{ nonce_hash: string }>("select nonce_hash from invitation where intended_verified_email = $1", [inviteeEmail]);
  expect(stored.rows).toHaveLength(1);
  expect(stored.rows[0]?.nonce_hash).not.toContain(token);

  const invitee = await contextFor(browser, "non-staff", inviteeEmail);
  const page = await invitee.context.newPage();
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  const response = await page.goto(link);
  expect(response?.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response?.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByRole("button", { name: "Accept invitation" })).toBeVisible();
  // The fragment is removed from the address bar before anything else happens, and no request carried it.
  expect(page.url()).toBe(`${dbInfo().origin}/portal/accept`);
  expect(requests.every((url) => !url.includes(token))).toBe(true);

  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole("heading", { level: 1, name: orgName })).toBeVisible();
  await expect(page.getByText("Role:")).toContainText("Viewer");
  await expect(page.getByText("Your campaigns will appear here once your first booking is confirmed.")).toBeVisible();
  // The portal has no public site navigation of staff links.
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);

  // Reusing the same link fails with the uniform message.
  const again = await invitee.context.newPage();
  await again.goto(link);
  await again.getByRole("button", { name: "Accept invitation" }).click();
  await expect(again.locator("main").getByRole("alert")).toContainText("This invitation is not valid.");

  // Staff sees the member and the accepted invitation, then revokes the member: denied on the next request.
  await staffPage.goto(orgPath);
  await expect(staffPage.getByRole("region", { name: "Invitations" })).toContainText("Accepted");
  await staffPage.getByRole("button", { name: `Revoke access for ${inviteeEmail}` }).click();
  await expect(staffPage.getByRole("status")).toContainText("Member access revoked");
  // The member had no other scope, so revocation also ended their session: they see the sign-in prompt, never the organization.
  await page.goto("/portal");
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(page.getByText(orgName)).toHaveCount(0);
  await expect(page.getByText("Your campaigns will appear here")).toHaveCount(0);
  const api = await page.request.post("/api/v1/portal/invitations/accept", { data: { token }, headers: { origin: dbInfo().origin } });
  expect(api.status()).toBe(401);

  await staff.context.close();
  await invitee.context.close();
});

test("a verified user with a different email is refused with the uniform message and the invitation survives", async ({ browser }) => {
  const staff = await contextFor(browser, "staff");
  const staffPage = await staff.context.newPage();
  const orgPath = await createOrg(staffPage, unique("Synthetic Mismatch"));
  const link = await invite(staffPage, orgPath, `${unique("intended")}@example.test`);

  const other = await contextFor(browser, "non-staff");
  const page = await other.context.newPage();
  await page.goto(link);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("This invitation is not valid.");
  const pending = await db().query("select 1 from invitation where consumed_at is null and organization_id = $1", [orgPath.split("/").pop()]);
  expect(pending.rowCount).toBe(1);

  await page.goto("/portal");
  await expect(page.getByRole("heading", { level: 1, name: "No portal access" })).toBeVisible();
  await staff.context.close();
  await other.context.close();
});

test("an unverified email is refused, a revoked invitation and a missing token show safe states", async ({ browser }) => {
  const staff = await contextFor(browser, "staff");
  const staffPage = await staff.context.newPage();
  const orgPath = await createOrg(staffPage, unique("Synthetic Revoked"));
  const email = `${unique("rev")}@example.test`;
  const link = await invite(staffPage, orgPath, email);
  await staffPage.goto(orgPath);
  await staffPage.getByRole("button", { name: `Revoke invitation for ${email}` }).click();
  await expect(staffPage.getByRole("status")).toContainText("Invitation revoked");

  const invitee = await contextFor(browser, "non-staff", email);
  const page = await invitee.context.newPage();
  await page.goto(link);
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("This invitation is not valid.");

  const unverified = await contextFor(browser, "unverified");
  const p2 = await unverified.context.newPage();
  await p2.goto(link);
  await p2.getByRole("button", { name: "Accept invitation" }).click();
  await expect(p2.locator("main").getByRole("alert")).toContainText("does not have a verified email");

  const anon = await browser.newContext({ baseURL: dbInfo().origin });
  const p3 = await anon.newPage();
  await p3.goto(link);
  await p3.getByRole("button", { name: "Accept invitation" }).click();
  await expect(p3.getByText("Sign in with Google first.")).toBeVisible();
  await expect(p3.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await p3.goto("/portal/accept");
  await expect(p3.locator("main").getByRole("alert")).toContainText("needs the full invitation link");

  for (const c of [staff.context, invitee.context, unverified.context, anon]) await c.close();
});

test("a staff user who is not a member is denied the portal, and a member is not staff", async ({ browser }) => {
  const staff = await contextFor(browser, "staff");
  const page = await staff.context.newPage();
  await page.goto("/portal");
  await expect(page.getByRole("heading", { level: 1, name: "No portal access" })).toBeVisible();
  await staff.context.close();

  const staffAdmin = await contextFor(browser, "staff");
  const sp = await staffAdmin.context.newPage();
  const orgPath = await createOrg(sp, unique("Synthetic NotStaff"));
  const email = `${unique("member")}@example.test`;
  const link = await invite(sp, orgPath, email, "ADVERTISER_ADMIN");
  const member = await contextFor(browser, "non-staff", email);
  const mp = await member.context.newPage();
  await mp.goto(link);
  await mp.getByRole("button", { name: "Accept invitation" }).click();
  await expect(mp).toHaveURL(/\/portal$/);
  await expect(mp.getByText("Role:")).toContainText("Admin");
  expect((await mp.request.get("/api/v1/admin/organizations")).status()).toBe(403);
  await mp.goto("/admin/organizations");
  await expect(mp.getByRole("heading", { name: "Access denied" })).toBeVisible();
  await staffAdmin.context.close();
  await member.context.close();
});

test("anonymous visitors get the sign-in prompt on /portal and the portal APIs refuse them", async ({ browser, request }) => {
  const anon = await browser.newContext({ baseURL: dbInfo().origin });
  const page = await anon.newPage();
  const response = await page.goto("/portal");
  expect(response?.headers()["cache-control"]).toContain("no-store");
  expect(response?.headers()["x-robots-tag"]).toContain("noindex");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  // No public site navigation or footer inside the portal.
  await expect(page.getByRole("link", { name: "Get a quote" })).toHaveCount(0);
  await expect(page.getByRole("contentinfo")).toHaveCount(0);
  await expect(page.getByText(/Staff sign in/)).toHaveCount(0);
  await anon.close();
  const post = await request.post("/api/v1/portal/invitations/accept", { data: { token: "x" }, headers: { origin: dbInfo().origin } });
  expect([401, 404]).toContain(post.status());
  const list = await request.get("/api/v1/admin/organizations");
  expect(list.status()).toBe(401);
});

test("axe finds no serious or critical violations on /portal, /portal/accept and /admin/organizations", async ({ browser }) => {
  const staff = await contextFor(browser, "staff");
  const sp = await staff.context.newPage();
  const orgPath = await createOrg(sp, unique("Synthetic A11y"));
  const email = `${unique("a11y")}@example.test`;
  const link = await invite(sp, orgPath, email);
  for (const route of ["/admin/organizations", orgPath]) {
    await sp.goto(route);
    expect(await blocking(sp), route).toEqual([]);
  }
  // Invitation panel visible.
  await sp.goto(orgPath);
  await sp.getByLabel(/Email address/).fill(`${unique("panel")}@example.test`);
  await sp.getByRole("button", { name: "Create invitation" }).click();
  await expect(sp.getByTestId("invitation-link-panel")).toBeVisible();
  expect(await blocking(sp), "invitation panel").toEqual([]);

  const anon = await browser.newContext({ baseURL: dbInfo().origin });
  const ap = await anon.newPage();
  await ap.goto("/portal");
  expect(await blocking(ap), "/portal anonymous").toEqual([]);
  await ap.goto("/portal/accept");
  expect(await blocking(ap), "/portal/accept missing").toEqual([]);
  await ap.goto(link);
  await expect(ap.getByRole("button", { name: "Accept invitation" })).toBeVisible();
  expect(await blocking(ap), "/portal/accept ready").toEqual([]);

  const member = await contextFor(browser, "non-staff", email);
  const mp = await member.context.newPage();
  await mp.goto(link);
  await mp.getByRole("button", { name: "Accept invitation" }).click();
  await expect(mp).toHaveURL(/\/portal$/);
  expect(await blocking(mp), "/portal member").toEqual([]);

  const other = await contextFor(browser, "non-staff");
  const op = await other.context.newPage();
  await op.goto("/portal");
  expect(await blocking(op), "/portal denied").toEqual([]);
  for (const c of [staff.context, anon, member.context, other.context]) await c.close();
});

test("the accept flow works with the keyboard alone", async ({ browser }) => {
  const staff = await contextFor(browser, "staff");
  const sp = await staff.context.newPage();
  const orgPath = await createOrg(sp, unique("Synthetic Keyboard"));
  const email = `${unique("kbd")}@example.test`;
  const link = await invite(sp, orgPath, email);
  const member = await contextFor(browser, "non-staff", email);
  const mp = await member.context.newPage();
  await mp.goto(link);
  const button = mp.getByRole("button", { name: "Accept invitation" });
  await expect(button).toBeVisible();
  await button.focus();
  await expect(button).toBeFocused();
  await mp.keyboard.press("Enter");
  await expect(mp).toHaveURL(/\/portal$/);
  await expect(mp.getByRole("heading", { level: 1 })).toBeVisible();
  await staff.context.close();
  await member.context.close();
});

for (const width of [320, 360, 768, 1440]) {
  test(`no horizontal overflow at ${width}px`, async ({ browser }) => {
    const staff = await contextFor(browser, "staff");
    const sp = await staff.context.newPage();
    await sp.setViewportSize({ width, height: 900 });
    const orgPath = await createOrg(sp, unique("Synthetic Overflow Organization With A Long Display Name"));
    const email = `${unique("overflow-with-a-fairly-long-address")}@example.test`;
    const link = await invite(sp, orgPath, email);
    const anon = await browser.newContext({ baseURL: dbInfo().origin });
    const ap = await anon.newPage();
    await ap.setViewportSize({ width, height: 900 });
    const member = await contextFor(browser, "non-staff", email);
    const mp = await member.context.newPage();
    await mp.setViewportSize({ width, height: 900 });
    await mp.goto(link);
    await mp.getByRole("button", { name: "Accept invitation" }).click();
    await expect(mp).toHaveURL(/\/portal$/);
    const checks: Array<[Page, string]> = [[sp, orgPath], [sp, "/admin/organizations"], [ap, "/portal"], [ap, "/portal/accept"], [mp, "/portal"]];
    for (const [page, route] of checks) {
      await page.goto(route);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${route} at ${width}`).toBeLessThanOrEqual(0);
    }
    // The invitation panel (long link) also fits.
    await sp.goto(orgPath);
    await sp.getByLabel(/Email address/).fill(`${unique("panel")}@example.test`);
    await sp.getByRole("button", { name: "Create invitation" }).click();
    await expect(sp.getByTestId("invitation-link-panel")).toBeVisible();
    expect(await sp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `panel at ${width}`).toBeLessThanOrEqual(0);
    for (const c of [staff.context, anon, member.context]) await c.close();
  });
}
