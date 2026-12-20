import { expect, test } from "@playwright/test";
import { expectNoCspViolations, watchCsp } from "../csp";
import { CATALOG_DB_FILE, createPublished, signInStaff } from "./helpers";

test("catalog pages and admin location pages load with zero CSP violations", async ({ page, context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
  const f = await createPublished(page, { area: "Osu" });
  const collected = await watchCsp(page);
  for (const path of ["/locations", f.url, "/admin/locations", `/admin/locations/${f.siteId}`]) {
    await expectNoCspViolations(page, path, collected);
  }
  expect((await page.request.get(f.url)).headers()["content-security-policy"]).toContain("img-src 'self' data:");
});
