import { expect, test } from "@playwright/test";
import { createPublished, LEADS_DB_FILE, signInStaff } from "../catalog/helpers";

// This app runs with ENABLE_PUBLIC_INVENTORY=false but a real database. A fully published synthetic
// placement must still be hidden everywhere public.
test("with the inventory flag off, a published placement is hidden from every public surface", async ({ page, context }) => {
  await signInStaff(context, LEADS_DB_FILE);
  const f = await createPublished(page);

  await page.goto("/locations");
  await expect(page.getByTestId("locations-empty")).toBeVisible();
  await expect(page.getByText(f.title)).toHaveCount(0);
  expect((await page.request.get(f.url)).status()).toBe(404);
  const list = await page.request.get("/api/v1/placements");
  expect(await list.text()).not.toContain(f.slug);
  expect((await page.request.get(`/api/v1/placements/${f.slug}`)).status()).toBe(404);
});
