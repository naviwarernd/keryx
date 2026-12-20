import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { signInStaff, LEADS_DB_FILE } from "../catalog/helpers";
import { db } from "./helpers";

// 1001 synthetic leads under one unique marker are inserted and removed again, so other specs are unaffected.
test("the leads page warns when a CSV export would be capped at 1000", async ({ page, context }) => {
  await signInStaff(context, LEADS_DB_FILE);
  const marker = `CAP${randomBytes(4).toString("hex")}`;
  const insert = (count: number) =>
    db().query(
      `INSERT INTO lead (reference, type, name, organization, normalized_email, consent_version, consent_ack_at)
       SELECT 'KX-' || upper(substr(md5($1 || i::text), 1, 8)), 'HOST', $1 || ' ' || i, 'SYNTHETIC', 'cap@example.test', 'v', now() FROM generate_series(1, $2::int) AS i`,
      [marker, count],
    );
  try {
    await insert(1000);
    await page.goto(`/admin/leads?q=${marker}`);
    await expect(page.getByTestId("export-link")).toHaveAttribute("href", `/api/v1/admin/leads/export?q=${marker}`);
    await expect(page.getByTestId("export-truncated")).toHaveCount(0);

    await db().query(
      `INSERT INTO lead (reference, type, name, organization, normalized_email, consent_version, consent_ack_at)
       VALUES ('KX-' || upper(substr(md5($1 || 'extra'), 1, 8)), 'HOST', $1 || ' extra', 'SYNTHETIC', 'cap@example.test', 'v', now())`,
      [marker],
    );
    await page.goto(`/admin/leads?q=${marker}`);
    await expect(page.getByTestId("export-truncated")).toContainText("1001 leads match these filters");
    await expect(page.getByTestId("export-truncated")).toContainText("newest 1000");
  } finally {
    await db().query("DELETE FROM lead WHERE name LIKE $1", [`${marker}%`]);
  }
});
