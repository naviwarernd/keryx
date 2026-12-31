import { expect, test } from "@playwright/test";
import { expectNoCspViolations, watchCsp } from "../csp";
import { CATALOG_DB_FILE, createPublished, pool, signInStaff, uniq } from "./helpers";

test("catalog pages and admin location pages load with zero CSP violations", async ({ page, context }) => {
  await signInStaff(context, CATALOG_DB_FILE);
  const f = await createPublished(page, { area: "Osu" });
  const collected = await watchCsp(page);
  for (const path of ["/locations", f.url, "/admin/locations", `/admin/locations/${f.siteId}`]) {
    await expectNoCspViolations(page, path, collected);
  }
  expect((await page.request.get(f.url)).headers()["content-security-policy"]).toContain("img-src 'self' data:");
});

test("public pages, the placements API and the sitemap never expose private site fields", async ({ page, context, request }) => {
  await signInStaff(context, CATALOG_DB_FILE);
  const f = await createPublished(page, { area: "Osu" });
  const marker = uniq("PRIVATE");
  const internal = `${marker}-internal`;
  const address = `${marker}-address`;
  const contact = `${marker}-contact`;
  await pool(CATALOG_DB_FILE).query("UPDATE site SET internal_name = $1, private_address = $2, private_contact = $3 WHERE id = $4", [internal, address, contact, f.siteId]);

  const bodies = await Promise.all(
    ["/locations", f.url, "/api/v1/placements", "/sitemap.xml"].map(async (path) => {
      const response = await request.get(path);
      expect(response.status(), path).toBe(200);
      return { path, text: await response.text() };
    }),
  );
  // The catalog is paged and the e2e database accumulates synthetic placements, so follow the cursor until the new one appears.
  let listing = bodies.find((b) => b.path === "/api/v1/placements")?.text ?? "";
  for (let cursor = (JSON.parse(listing) as { data: { nextCursor: string | null } }).data.nextCursor, pages = 0; cursor && !listing.includes(f.title) && pages < 20; pages += 1) {
    const next = await request.get(`/api/v1/placements?cursor=${encodeURIComponent(cursor)}`);
    expect(next.status()).toBe(200);
    const text = await next.text();
    bodies.push({ path: `/api/v1/placements?cursor=${pages}`, text });
    listing += text;
    cursor = (JSON.parse(text) as { data: { nextCursor: string | null } }).data.nextCursor;
  }
  expect(listing).toContain(f.title);
  for (const { path, text } of bodies) {
    for (const secret of [marker, internal, address, contact]) expect(text, `${path} leaks ${secret}`).not.toContain(secret);
    expect(text, path).not.toMatch(/private_address|privateAddress|private_contact|privateContact|internal_name|internalName|readiness_/i);
  }
});
