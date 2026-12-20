import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { dbInfo } from "./helpers";

// Run only on request: SCREENSHOTS=1 pnpm test:e2e. Synthetic users and organizations only, in the disposable e2e database.
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to capture docs/screenshots");

type Seeded = { name: string; value: string; email: string };
function seed(kind: "staff" | "non-staff", email?: string): Seeded {
  const out = execFileSync("pnpm", ["exec", "tsx", "--conditions", "react-server", "scripts/e2e-seed-session.ts", kind, ...(email ? [email] : [])], {
    env: { ...process.env, APP_ENV: "test" },
    encoding: "utf8",
  });
  return JSON.parse(out.trim().split("\n").pop() ?? "") as Seeded;
}

for (const width of [360, 1440]) {
  test(`screenshots portal and organizations at ${width}`, async ({ browser }) => {
    const size = { width, height: 900 };
    const staff = seed("staff");
    const staffCtx = await browser.newContext({ baseURL: dbInfo().origin, viewport: size });
    await staffCtx.addCookies([{ name: staff.name, value: staff.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
    const sp = await staffCtx.newPage();

    await sp.goto("/admin/organizations");
    await sp.getByLabel("Display name").fill(`Synthetic Advertiser ${width}`);
    await sp.getByRole("button", { name: "Create organization" }).click();
    await expect(sp).toHaveURL(/\/admin\/organizations\/[0-9a-f-]{36}/);
    const orgPath = new URL(sp.url()).pathname;
    await sp.goto("/admin/organizations");
    await sp.screenshot({ path: `docs/screenshots/admin-organizations-${width}.png`, fullPage: true });

    const email = `ama.portal.${width}@example.test`;
    await sp.goto(orgPath);
    await sp.getByLabel(/Email address/).fill(email);
    await sp.getByRole("button", { name: "Create invitation" }).click();
    const link = await sp.getByTestId("invitation-link").inputValue();
    // The shot shows the one-time panel with the (single-use, disposable database) link.
    await sp.screenshot({ path: `docs/screenshots/admin-organization-invited-${width}.png`, fullPage: true });

    const member = seed("non-staff", email);
    const memberCtx = await browser.newContext({ baseURL: dbInfo().origin, viewport: size });
    await memberCtx.addCookies([{ name: member.name, value: member.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
    const mp = await memberCtx.newPage();
    await mp.goto(link);
    await expect(mp.getByRole("button", { name: "Accept invitation" })).toBeVisible();
    await mp.screenshot({ path: `docs/screenshots/portal-accept-${width}.png`, fullPage: true });
    await mp.getByRole("button", { name: "Accept invitation" }).click();
    await expect(mp).toHaveURL(/\/portal$/);
    await mp.screenshot({ path: `docs/screenshots/portal-home-${width}.png`, fullPage: true });
    await sp.goto(orgPath);
    await sp.screenshot({ path: `docs/screenshots/admin-organization-detail-${width}.png`, fullPage: true });

    // Used link: the uniform error state.
    const again = await memberCtx.newPage();
    await again.setViewportSize(size);
    await again.goto(link);
    await again.getByRole("button", { name: "Accept invitation" }).click();
    await expect(again.locator("main").getByRole("alert")).toBeVisible();
    await again.screenshot({ path: `docs/screenshots/portal-accept-invalid-${width}.png`, fullPage: true });

    // Signed in but not a member, and signed out.
    const other = seed("non-staff");
    const otherCtx = await browser.newContext({ baseURL: dbInfo().origin, viewport: size });
    await otherCtx.addCookies([{ name: other.name, value: other.value, url: dbInfo().origin, httpOnly: true, sameSite: "Lax" }]);
    const op = await otherCtx.newPage();
    await op.goto("/portal");
    await op.screenshot({ path: `docs/screenshots/portal-denied-${width}.png`, fullPage: true });
    const anonCtx = await browser.newContext({ baseURL: dbInfo().origin, viewport: size });
    const ap = await anonCtx.newPage();
    await ap.goto("/portal");
    await ap.screenshot({ path: `docs/screenshots/portal-signin-${width}.png`, fullPage: true });
    for (const c of [staffCtx, memberCtx, otherCtx, anonCtx]) await c.close();
  });
}
